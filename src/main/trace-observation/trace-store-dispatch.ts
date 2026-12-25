import {
  TRACE_POLICY_VERSION,
  type TraceHolding,
  type TraceStoreFailure
} from '../../shared/trace-observation'
import type { TraceControlStore } from './trace-control-store'
import type { TraceEventStore } from './trace-event-store'
import { TraceStoreOfflineError, type TraceStoreAdapter } from './trace-store-adapter'

const DELIVERY_EVENTS = 64
const CALL_TIMEOUT_MS = 30_000
const FIRST_RETRY_MS = 30_000
const LAST_RETRY_MS = 60 * 60_000
const DAY_MS = 24 * 60 * 60_000

type ConnectedStore = {
  adapter: TraceStoreAdapter
  running: Promise<void> | null
  again: boolean
  /** Asked to skip the wait that follows a failure. */
  urgent: boolean
  call: AbortController | null
  failures: number
  retryAt: number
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
      retryAt: 0
    }
    this.stores.set(adapter.id, store)
    this.wake({ now: true })
    return () => {
      if (this.stores.get(adapter.id) === store) {
        this.stores.delete(adapter.id)
      }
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

  /** `now` ignores the wait after a failure. */
  wake({ now = false } = {}): void {
    for (const store of this.stores.values()) {
      if (now) {
        store.retryAt = 0
        store.urgent = true
      }
      store.again = true
      store.running ??= this.run(store)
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
      const failure = await this.purgeThenDeliver(store)
      if (failure) {
        const wait = Math.min(FIRST_RETRY_MS * 2 ** store.failures, LAST_RETRY_MS)
        store.retryAt = store.urgent ? 0 : this.deps.now() + wait
        store.failures += 1
      } else {
        store.failures = 0
      }
    }
    store.running = null
  }

  private async purgeThenDeliver(store: ConnectedStore): Promise<TraceStoreFailure | null> {
    try {
      return (await this.purge(store)) ?? (await this.deliver(store))
    } catch {
      return 'failed'
    }
  }

  private isCurrent(store: ConnectedStore): boolean {
    return this.stores.get(store.adapter.id) === store
  }

  private async purge(store: ConnectedStore): Promise<TraceStoreFailure | null> {
    const { id } = store.adapter
    const control = this.deps.control()
    for (const purge of control?.pendingPurges(id) ?? []) {
      control?.notePurgeAttempt(purge.id, id)
      const failure = await this.call(store, (signal) =>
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
      if (failure) {
        this.deps.control()?.notePurgeFailure(purge.id, id, failure)
        return failure
      }
      this.deps.control()?.acknowledgePurge(purge.id, id, this.deps.now())
    }
    return null
  }

  private async deliver(store: ConnectedStore): Promise<TraceStoreFailure | null> {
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
        const rows = events.after(collection, events.exportedThrough(id, collection), {
          limit: DELIVERY_EVENTS,
          receivedSince: this.deps.now() - maxAge
        })
        const last = rows.at(-1)
        if (!last) {
          break
        }
        control.expose(collection, id)
        const failure = await this.call(store, (signal) =>
          store.adapter.deliver(
            {
              version: 1,
              collection,
              policyVersion: TRACE_POLICY_VERSION,
              retainUntil: new Date(
                Math.min(...rows.map((row) => row.receivedAt)) + maxAge
              ).toISOString(),
              events: rows.map((row) => row.event)
            },
            signal
          )
        )
        if (failure) {
          return failure
        }
        // Consent can end while the call is out, and its queue position went with it.
        if (this.deps.control()?.collectionKey(collection)) {
          this.deps.events()?.noteExported(id, collection, last.position)
        }
      }
    }
    return null
  }

  /** Never keeps an adapter's message, which can quote what it was sent. */
  private async call(
    store: ConnectedStore,
    run: (signal: AbortSignal) => Promise<void>
  ): Promise<TraceStoreFailure | null> {
    const controller = new AbortController()
    store.call = controller
    let timer: NodeJS.Timeout | undefined
    const timedOut = new Promise<TraceStoreFailure>((resolve) => {
      timer = setTimeout(() => {
        controller.abort()
        resolve('timeout')
      }, this.deps.callTimeoutMs ?? CALL_TIMEOUT_MS)
    })
    try {
      return await Promise.race([run(controller.signal).then(() => null), timedOut])
    } catch (error) {
      return error instanceof TraceStoreOfflineError ? 'offline' : 'failed'
    } finally {
      clearTimeout(timer)
      store.call = null
    }
  }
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
