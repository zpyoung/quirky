import {
  TRACE_POLICY_VERSION,
  type TraceExportFailure,
  type TraceHolding,
  type TraceStoreFailure
} from '../../shared/trace-observation'
import type { TraceControlStore } from './trace-control-store'
import type { TraceEventStore } from './trace-event-store'
import { receivedSince } from './trace-history-limits'
import { isTraceReader, type TraceReaders } from './trace-readers'
import { TraceStoreError, TraceStoreLostError, type TraceStoreAdapter } from './trace-store-adapter'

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

type Problem = {
  failure: TraceExportFailure
  retryAfterMs: number | null
  isLost?: true
  /** Quirky ended the call itself, which says nothing about the store. */
  wasCut?: true
}

type Backoff = {
  failure: TraceExportFailure | null
  /** In a row. */
  failures: number
  /** Calls the store broke off since one last worked. */
  losses: number
  until: number
  /** The store's return ends the wait. */
  endsOnReturn: boolean
  timer: NodeJS.Timeout | null
}

type ConnectedStore = {
  adapter: TraceStoreAdapter
  running: Promise<void> | null
  again: boolean
  /** Deletions wait apart from the rest, so an erase can go out while a busy store is left alone. */
  purging: Backoff
  sending: Backoff
  /** An erase, or the store's return, came while a call was out. That call's failure starts no wait. */
  isUrgent: boolean
  isBack: boolean
  call: AbortController | null
  wasCut: boolean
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
  readers?: Pick<TraceReaders, 'isConnected' | 'holdings'>
}

const newBackoff = (): Backoff => ({
  failure: null,
  failures: 0,
  losses: 0,
  until: 0,
  endsOnReturn: false,
  timer: null
})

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
    if (this.stores.has(adapter.id) || isTraceReader(adapter.id)) {
      throw new Error('trace_store_already_connected')
    }
    const store: ConnectedStore = {
      adapter,
      running: null,
      again: false,
      purging: newBackoff(),
      sending: newBackoff(),
      isUrgent: false,
      isBack: false,
      call: null,
      wasCut: false,
      stuck: null,
      expireAt: 0,
      purged: false
    }
    this.stores.set(adapter.id, store)
    adapter.onReady?.(() => this.reconnected(store))
    this.wakeStore(store)
    return () => {
      if (this.stores.get(adapter.id) === store) {
        this.stores.delete(adapter.id)
      }
      stopTimers(store)
      store.call?.abort()
    }
  }

  isConnected(id: string): boolean {
    return this.stores.has(id) || this.deps.readers?.isConnected(id) === true
  }

  holdings(id: string): TraceHolding[] | null {
    const store = this.stores.get(id)
    return store ? [...store.adapter.holds] : (this.deps.readers?.holdings(id) ?? null)
  }

  keepsDeletedBytes(id: string): boolean {
    return this.stores.get(id)?.adapter.keepsDeletedBytes === true
  }

  standing(id: string): { lastFailure: TraceExportFailure | null; retryAt: number | null } {
    const store = this.stores.get(id)
    if (!store) {
      return { lastFailure: this.isConnected(id) ? null : 'offline', retryAt: null }
    }
    const { failure, until } = store.purging.failure ? store.purging : store.sending
    return { lastFailure: failure, retryAt: failure && until > this.deps.now() ? until : null }
  }

  wake(): void {
    for (const store of this.stores.values()) {
      this.wakeStore(store)
    }
  }

  /** Cuts off what is on its way and asks for the deletions now, also after a failure. */
  wakeForErase(): void {
    this.abortCalls()
    for (const store of this.stores.values()) {
      store.isUrgent = true
      store.purging.until = 0
      this.wakeStore(store)
    }
  }

  /** Ends only a wait that `endsOnReturn`. One that a store asked for goes on. */
  private reconnected(store: ConnectedStore): void {
    store.isBack = true
    for (const backoff of [store.purging, store.sending]) {
      if (backoff.endsOnReturn) {
        backoff.until = 0
      }
    }
    this.wakeStore(store)
  }

  private wakeStore(store: ConnectedStore): void {
    store.again = true
    store.running ??= this.run(store)
  }

  /** Final. `settled` still waits for the calls it cuts off. */
  stop(): void {
    this.stopped = true
    this.abortCalls()
    for (const store of this.stores.values()) {
      stopTimers(store)
    }
  }

  abortCalls(): void {
    for (const store of this.stores.values()) {
      store.wasCut = true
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
    while (store.again && this.isCurrent(store)) {
      store.again = false
      store.isUrgent = false
      store.isBack = false
      if (await this.attempt(store, store.purging, () => this.purge(store))) {
        await this.attempt(
          store,
          store.sending,
          async () => (await this.deliver(store)) ?? (await this.expire(store))
        )
      }
    }
    store.running = null
  }

  /** Returns whether it was done, and not put off or failed. */
  private async attempt(
    store: ConnectedStore,
    backoff: Backoff,
    run: () => Promise<Problem | null>
  ): Promise<boolean> {
    if (this.deps.now() < backoff.until) {
      return false
    }
    const problem = await run().catch((): Problem => ({ failure: 'failed', retryAfterMs: null }))
    if (problem?.wasCut) {
      store.again = true
      return false
    }
    backoff.failure = problem?.failure ?? null
    if (problem) {
      this.retryLater(store, backoff, problem)
      return false
    }
    backoff.failures = 0
    backoff.losses = 0
    return true
  }

  private retryLater(
    store: ConnectedStore,
    backoff: Backoff,
    { failure, retryAfterMs, isLost }: Problem
  ): void {
    const asked = retryAfterMs ?? FIRST_RETRY_MS * 2 ** backoff.failures
    const wait = Math.min(Math.max(asked, SHORTEST_WAIT_MS), LAST_RETRY_MS)
    backoff.failures += 1
    backoff.losses += isLost ? 1 : 0
    // Only the first loss: a batch that stops the store would stop it again on every return.
    backoff.endsOnReturn = failure === 'offline' || (isLost === true && backoff.losses === 1)
    const isDue =
      (store.isUrgent && backoff === store.purging) || (store.isBack && backoff.endsOnReturn)
    backoff.until = isDue ? 0 : this.deps.now() + wait
    clearTimeout(backoff.timer ?? undefined)
    backoff.timer = setTimeout(() => {
      if (this.isCurrent(store)) {
        // A timer can fire a moment early by the clock.
        backoff.until = 0
        this.wakeStore(store)
      }
    }, wait)
    backoff.timer.unref()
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
  private isBeyondHelp(store: ConnectedStore, { failure, wasCut }: Problem, at: number): boolean {
    if (wasCut || failure === 'offline' || failure === 'busy') {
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
    store.wasCut = false
    let timer: NodeJS.Timeout | undefined
    const failed = (
      failure: TraceExportFailure,
      more: Partial<Problem> = {}
    ): { problem: Problem; refused: number } => ({
      problem: {
        failure,
        retryAfterMs: null,
        ...more,
        ...(store.wasCut ? { wasCut: true } : {})
      },
      refused: 0
    })
    const timedOut = new Promise<ReturnType<typeof failed>>((resolve) => {
      timer = setTimeout(() => {
        resolve(failed('timeout'))
        controller.abort()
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
        ? failed(error.failure, {
            retryAfterMs: error.retryAfterMs,
            ...(error instanceof TraceStoreLostError ? { isLost: true } : {})
          })
        : failed('failed')
    } finally {
      clearTimeout(timer)
      store.call = null
    }
  }
}

function stopTimers({ purging, sending }: ConnectedStore): void {
  clearTimeout(purging.timer ?? undefined)
  clearTimeout(sending.timer ?? undefined)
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
