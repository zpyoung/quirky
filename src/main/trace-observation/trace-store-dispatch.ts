import {
  TRACE_POLICY_VERSION,
  type TraceExportFailure,
  type TraceHolding,
  type TraceStoreFailure
} from '../../shared/trace-observation'
import type { TraceControlStore } from './trace-control-store'
import type { TraceEventStore } from './trace-event-store'
import { receivedSince } from './trace-history-limits'
import { TraceStoreError, type TraceStoreAdapter } from './trace-store-adapter'

const DELIVERY_EVENTS = 64
const CALL_TIMEOUT_MS = 30_000
const FIRST_RETRY_MS = 30_000
const LAST_RETRY_MS = 60 * 60_000
// A store asked for these waits itself, and still can't be asked in a tight loop.
const SHORTEST_WAIT_MS = 1_000
const EXPIRY_INTERVAL_MS = 5 * 60_000
// About an hour of the waits above. What a store always fails on must not hold up the rest.
const BATCH_ATTEMPTS = 8
const DAY_MS = 24 * 60 * 60_000

type Problem = { failure: TraceExportFailure; retryAfterMs: number | null }

type ConnectedStore = {
  adapter: TraceStoreAdapter
  running: Promise<void> | null
  again: boolean
  /** Asked to skip the wait that follows a failure. */
  urgent: boolean
  call: AbortController | null
  failures: number
  retryAt: number
  retry: NodeJS.Timeout | null
  lastFailure: TraceExportFailure | null
  /** The first position of a batch that the store failed on, and how often. */
  stuck: { at: number; attempts: number } | null
  expireAt: number
  /** Whether a purge ran since the last expiry, which removes what still arrived after it. */
  purged: boolean
}

type DispatchDeps = {
  /** Null while Observe was never turned on here. */
  control: () => TraceControlStore | null
  /** Null while the event storage can't be opened. */
  events: () => TraceEventStore | null
  now: () => number
  callTimeoutMs?: number
}

/**
 * Sends each connected store its deletions, then its events, one call at a time. The order means that
 * a delivery cut off by an erase settles, or times out, before the store is asked to delete.
 */
export class TraceStoreDispatch {
  private readonly stores = new Map<string, ConnectedStore>()
  private stopped = false

  constructor(private readonly deps: DispatchDeps) {}

  /** Returns the disconnect. A disconnected store keeps its pending deletions. */
  connect(adapter: TraceStoreAdapter): () => void {
    if (this.stores.has(adapter.id)) {
      throw new Error('trace_store_already_connected')
    }
    const store: ConnectedStore = {
      adapter,
      running: null,
      again: false,
      urgent: false,
      call: null,
      failures: 0,
      retryAt: 0,
      retry: null,
      lastFailure: null,
      stuck: null,
      expireAt: 0,
      purged: false
    }
    this.stores.set(adapter.id, store)
    adapter.onReady?.(() => this.wakeStore(store, true))
    this.wake({ now: true })
    return () => {
      if (this.stores.get(adapter.id) === store) {
        this.stores.delete(adapter.id)
      }
      clearTimeout(store.retry ?? undefined)
      store.call?.abort()
    }
  }

  isConnected(id: string): boolean {
    return this.stores.has(id)
  }

  holdings(id: string): TraceHolding[] | null {
    const store = this.stores.get(id)
    return store ? [...store.adapter.holds] : null
  }

  keepsDeletedBytes(id: string): boolean {
    return this.stores.get(id)?.adapter.keepsDeletedBytes === true
  }

  standing(id: string): { lastFailure: TraceExportFailure | null; retryAt: number | null } {
    const store = this.stores.get(id)
    if (!store) {
      return { lastFailure: 'offline', retryAt: null }
    }
    const { lastFailure, retryAt } = store
    return { lastFailure, retryAt: lastFailure && retryAt > this.deps.now() ? retryAt : null }
  }

  /** `now` ignores the wait after a failure. */
  wake({ now = false } = {}): void {
    for (const store of this.stores.values()) {
      this.wakeStore(store, now)
    }
  }

  private wakeStore(store: ConnectedStore, now: boolean): void {
    if (now) {
      store.retryAt = 0
      store.urgent = true
    }
    store.again = true
    store.running ??= this.run(store)
  }

  /** Final. `settled` still waits for the calls it cuts off. */
  stop(): void {
    this.stopped = true
    this.abortCalls()
    for (const store of this.stores.values()) {
      clearTimeout(store.retry ?? undefined)
    }
  }

  abortCalls(): void {
    for (const store of this.stores.values()) {
      store.call?.abort()
    }
  }

  async settled(): Promise<void> {
    const stores = [...this.stores.values()]
    await Promise.all(stores.flatMap(({ running }) => (running ? [running] : [])))
  }

  private async run(store: ConnectedStore): Promise<void> {
    // Yields first, so `running` is set before it is cleared.
    await Promise.resolve()
    while (store.again && this.isCurrent(store) && this.deps.now() >= store.retryAt) {
      store.again = false
      store.urgent = false
      const problem = await this.purgeThenDeliver(store)
      store.lastFailure = problem?.failure ?? null
      if (problem) {
        this.retryLater(store, problem)
      } else {
        store.failures = 0
      }
    }
    store.running = null
  }

  private retryLater(store: ConnectedStore, { retryAfterMs }: Problem): void {
    const asked = retryAfterMs ?? FIRST_RETRY_MS * 2 ** store.failures
    const wait = Math.min(Math.max(asked, SHORTEST_WAIT_MS), LAST_RETRY_MS)
    store.failures += 1
    store.retryAt = store.urgent ? 0 : this.deps.now() + wait
    clearTimeout(store.retry ?? undefined)
    store.retry = setTimeout(() => {
      if (this.isCurrent(store)) {
        // A timer can fire a moment early by the clock.
        store.retryAt = 0
        this.wakeStore(store, false)
      }
    }, wait)
    store.retry.unref()
  }

  private async purgeThenDeliver(store: ConnectedStore): Promise<Problem | null> {
    try {
      return (await this.purge(store)) ?? (await this.deliver(store)) ?? (await this.expire(store))
    } catch {
      return { failure: 'failed', retryAfterMs: null }
    }
  }

  private isCurrent(store: ConnectedStore): boolean {
    return !this.stopped && this.stores.get(store.adapter.id) === store
  }

  private async purge(store: ConnectedStore): Promise<Problem | null> {
    const { id } = store.adapter
    const control = this.deps.control()
    for (const purge of control?.pendingPurges(id) ?? []) {
      control?.notePurgeAttempt(purge.id, id)
      const { problem } = await this.call(store, (signal) =>
        store.adapter.purge(
          {
            version: 1,
            purge: purge.id,
            collections: purge.collections,
            requestedAt: new Date(purge.requestedAt).toISOString()
          },
          signal
        )
      )
      if (problem) {
        this.deps.control()?.notePurgeFailure(purge.id, id, storedFailure(problem.failure))
        return problem
      }
      store.purged = true
      this.deps.control()?.acknowledgePurge(purge.id, id, this.deps.now())
    }
    return null
  }

  private async deliver(store: ConnectedStore): Promise<Problem | null> {
    const { id } = store.adapter
    const scopes = this.deps.control()?.scopes() ?? []
    for (const { project, agent } of scopes) {
      while (!store.again) {
        const events = this.deps.events()
        const control = this.deps.control()
        const grant = control?.scope(project, agent)
        if (!events || !control || !grant || !exportsTo(grant, id)) {
          break
        }
        const { collection, limits } = grant
        const maxAge = limits.maxAgeDays * DAY_MS
        events.exports.begin(id, collection)
        const rows = events.after(collection, events.exports.sentThrough(id, collection), {
          limit: DELIVERY_EVENTS,
          receivedSince: receivedSince(grant, this.deps.now())
        })
        const last = rows.at(-1)
        if (!last) {
          break
        }
        control.expose(collection, id)
        const batch = rows.map((row) => row.event)
        const { problem, refused } = await this.call(store, (signal) =>
          store.adapter.deliver(
            {
              version: 1,
              observer: control.observer(),
              collection,
              policyVersion: TRACE_POLICY_VERSION,
              retainUntil: new Date(
                Math.min(...rows.map((row) => row.receivedAt)) + maxAge
              ).toISOString(),
              events: batch,
              held: events.exports.related(collection, batch)
            },
            signal
          )
        )
        const abandoned = problem !== null && this.isBeyondHelp(store, problem, rows[0].position)
        if (problem && !abandoned) {
          return problem
        }
        store.stuck = null
        // Consent can end while the call is out, and its queue position went with it.
        if (this.deps.control()?.collectionKey(collection)) {
          this.deps.events()?.exports.noteSent(id, collection, last.position, {
            refused,
            ...(abandoned ? { unsent: rows.length } : { delivered: rows.length })
          })
        }
      }
    }
    return null
  }

  /** Whether the store answered and failed on this same batch so often that the rest goes first. */
  private isBeyondHelp(store: ConnectedStore, { failure }: Problem, at: number): boolean {
    if (failure === 'offline' || failure === 'busy') {
      return false
    }
    store.stuck = { at, attempts: store.stuck?.at === at ? store.stuck.attempts + 1 : 1 }
    return store.stuck.attempts >= BATCH_ATTEMPTS
  }

  private async expire(store: ConnectedStore): Promise<Problem | null> {
    const { id, expire } = store.adapter
    const control = this.deps.control()
    if (!expire || !control || store.again || this.deps.now() < store.expireAt) {
      return null
    }
    const collections = control.scopes().flatMap((scope) =>
      control
        .collections(scope.id)
        .filter((collection) => control.exposedTo(collection.id).includes(id))
        .map((collection) => ({
          collection: collection.id,
          receivedSince: receivedSince(scope, this.deps.now())
        }))
    )
    if (collections.length === 0 && !store.purged) {
      return null
    }
    const retention = { observer: control.observer(), collections }
    const { problem } = await this.call(store, (signal) =>
      expire.call(store.adapter, retention, signal)
    )
    if (!problem) {
      store.expireAt = this.deps.now() + EXPIRY_INTERVAL_MS
      store.purged = false
    }
    return problem
  }

  /** Never keeps an adapter's message, which can quote what it was sent. */
  private async call(
    store: ConnectedStore,
    run: (signal: AbortSignal) => Promise<void | { refused: number }>
  ): Promise<{ problem: Problem | null; refused: number }> {
    const controller = new AbortController()
    store.call = controller
    let timer: NodeJS.Timeout | undefined
    const failed = (failure: TraceExportFailure, retryAfterMs: number | null = null) => ({
      problem: { failure, retryAfterMs },
      refused: 0
    })
    const timedOut = new Promise<ReturnType<typeof failed>>((resolve) => {
      timer = setTimeout(() => {
        controller.abort()
        resolve(failed('timeout'))
      }, this.deps.callTimeoutMs ?? CALL_TIMEOUT_MS)
    })
    try {
      const done = run(controller.signal).then((kept) => ({
        problem: null,
        refused: kept?.refused ?? 0
      }))
      return await Promise.race([done, timedOut])
    } catch (error) {
      return error instanceof TraceStoreError
        ? failed(error.failure, error.retryAfterMs)
        : failed('failed')
    } finally {
      clearTimeout(timer)
      store.call = null
    }
  }
}

/** Builds that read this file before `busy` existed know only these. */
function storedFailure(failure: TraceExportFailure): TraceStoreFailure {
  return failure === 'busy' ? 'timeout' : failure
}

function exportsTo(
  grant: { collection: string | null; policyVersion: number; exportTo: string[] },
  store: string
): grant is { collection: string; policyVersion: number; exportTo: string[] } {
  return (
    grant.collection !== null &&
    grant.policyVersion === TRACE_POLICY_VERSION &&
    grant.exportTo.includes(store)
  )
}
