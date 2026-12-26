import { TRAJECTORY_CAPABILITIES, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { TraceHolding } from '../../shared/trace-observation'
import { rawWorkspaceId } from '../plugins/plugin-session-workspaces'
import { traceToken } from '../trajectory-capture/trace-event-envelope'
import { collectedTraceEvents } from './collected-trace-events'
import type { TraceControlStore } from './trace-control-store'
import type { TraceEventStore } from './trace-event-store'
import { receivedSince } from './trace-history-limits'
import { TraceObservationError } from './trace-observation-error'
import { isObserving } from './trace-observation-status'
import type { TraceObservationService, TraceSessionCaller } from './trace-observation-service'

const READER = 'plugin:'
const HOLDS: readonly TraceHolding[] = ['findings', 'cache']
const DAY_MS = 24 * 60 * 60_000

export const traceReaderId = (pluginKey: string): string => `${READER}${pluginKey}`
export const isTraceReader = (store: string): boolean => store.startsWith(READER)

type ChatRecord = TraceSessionCaller['record']

export type SharedTrace = {
  collection: string
  /** What the events call the chat and its run. */
  session: string
  run: string
  /** The chat's own events and its children's. */
  events: TrajectoryEvent[]
  /** Events of the whole collection that aren't here. They could be of this chat. */
  lost: number
  /** The oldest event of the chat passes its age limit then. */
  retainUntil: number
  /** Whether nothing the chat did since a time was removed, or came before the collection. */
  isWholeSince: (since: number) => boolean
  /** Whether everything it did since a time is past the age limit. */
  isPast: (at: number) => boolean
  /** What the events call an attempt that the agent named. */
  attemptName: (attempt: string) => string
}

type TraceReadersDeps = {
  control: () => TraceControlStore | null
  events: () => TraceEventStore | null
  now: () => number
  traces: Pick<TraceObservationService, 'openCollection' | 'status' | 'storedName' | 'captureKey'>
}

/**
 * Stores that ask for what they get, such as a plugin's import. Observe can't call them, so a
 * reader says on each pass which collections it still holds, and that settles its deletions.
 */
export class TraceReaders {
  private readonly connected = new Set<string>()
  private readonly bounds = new Map<string, { revision: string; ofRun: Map<string, string> }>()

  constructor(private readonly deps: TraceReadersDeps) {}

  connect(store: string): void {
    this.connected.add(store)
  }

  disconnect(store: string): void {
    this.connected.delete(store)
  }

  isConnected(store: string): boolean {
    return this.connected.has(store)
  }

  holdings(store: string): TraceHolding[] | null {
    return this.isConnected(store) ? [...HOLDS] : null
  }

  /** Opens the grants. Throws when they can't be read, and then nothing may be concluded from them. */
  async prepare(project: string): Promise<void> {
    await this.deps.traces.status(project)
  }

  /** The collections in `holding`, of any project, that the reader has to drop. An erased one is
   *  acknowledged only once the reader no longer names it. */
  settle(store: string, project: string, holding: readonly string[]): string[] {
    const control = this.deps.control()
    const scopes = this.scopes(project)
    const held = new Set(holding)
    for (const purge of control?.pendingPurges(store) ?? []) {
      if (scopes.some(({ id }) => id === purge.scope)) {
        control?.notePurgeAttempt(purge.id, store)
        if (!purge.collections.some((collection) => held.has(collection))) {
          control?.acknowledgePurge(purge.id, store, this.deps.now())
        }
      }
    }
    // What it names now is what a later erase has to wait for: once it holds nothing, it stops asking.
    for (const { id } of scopes.flatMap((scope) => control?.collections(scope.id) ?? [])) {
      if (held.has(id)) {
        control?.expose(id, store)
      } else {
        control?.withdraw(id, store)
      }
    }
    const kept = new Set(
      control?.scopes().flatMap((scope) => control.collections(scope.id).map(({ id }) => id))
    )
    return holding.filter((collection) => !kept.has(collection))
  }

  /** Whether a grant keeps the workspace out of everything that is learned from. */
  isHeldOut(project: string, workspaceId: string): boolean {
    const workspace = rawWorkspaceId(workspaceId)
    return this.scopes(project).some(({ holdouts }) => holdouts.includes(workspace))
  }

  /** Changes whenever `read` could give something else for a chat of the project. */
  revisions(store: string, project: string): (record: ChatRecord) => string {
    const scopes = this.scopes(project).map((scope) => ({
      ...scope,
      bounds: scope.collection === null ? null : this.runBounds(scope.collection),
      hasLost: scope.collection !== null && this.lostEvents(scope.collection) > 0
    }))
    return ({ provider, sessionId }) => {
      const scope = scopes.find(({ agent }) => agent === provider)
      if (!scope?.collection || !scope.exportTo.includes(store)) {
        return scope?.collection ? 'not-shared' : 'off'
      }
      const { collection, workspaces, branches, limits, bounds, hasLost } = scope
      const run = this.runName(collection, this.deps.traces.storedName(collection, sessionId))
      return JSON.stringify([
        collection,
        workspaces,
        branches,
        limits.maxAgeDays,
        bounds?.get(run) ?? null,
        // Another chat's gap makes this one's trace partial, and closing it makes it whole again.
        hasLost
      ])
    }
  }

  /** Null when the grant doesn't name this reader. From here on an erase waits for it. */
  async read(store: string, record: ChatRecord): Promise<SharedTrace | null> {
    // No agent asks here, so the chat's own proof isn't needed.
    const { collection, scope } = await this.deps.traces.openCollection(
      { record, holdsProof: true },
      TRAJECTORY_CAPABILITIES
    )
    const { session } = scope
    const events = this.deps.events()
    if (!events) {
      throw new TraceObservationError('storage_unavailable')
    }
    if (!this.openGrant(collection).grant.exportTo.includes(store)) {
      return null
    }
    const run = this.runName(collection, session)
    const oldest = receivedSince(this.openGrant(collection).grant, this.deps.now())
    const [first] = events.after(collection, 0, { limit: 1, run, receivedSince: oldest })
    let held = first
      ? await collectedTraceEvents(events, collection, { run, receivedSince: oldest })
      : []
    if (held.some(({ type }) => type === 'child')) {
      held = await collectedTraceEvents(events, collection, { receivedSince: oldest })
    }
    // An erase, or a new scope, during the read takes back what was read.
    const { control, grant, openedAt } = this.openGrant(collection)
    if (!grant.exportTo.includes(store)) {
      return null
    }
    if (held.length > 0) {
      control.expose(collection, store)
    }
    const lost = this.lostEvents(collection)
    const captureKey = this.deps.traces.captureKey(collection)
    return {
      collection,
      session,
      run,
      events: held,
      lost,
      retainUntil: (first?.receivedAt ?? this.deps.now()) + grant.limits.maxAgeDays * DAY_MS,
      isWholeSince: (since) =>
        lost === 0 && openedAt <= since && oldest <= since && events.keptSince(collection, since),
      isPast: (at) => at < oldest,
      attemptName: (attempt) =>
        this.deps.traces.storedName(collection, traceToken(captureKey, attempt))
    }
  }

  /**
   * One admission, one read: the collection's events with the scope handles and this
   * session's own stored name, all from the same grant. Opening a collection never creates
   * one; a grant lost or rotated during the read takes the snapshot back.
   */
  async snapshot(
    record: ChatRecord,
    holdsProof: boolean
  ): Promise<{ events: TrajectoryEvent[]; project: string; host: string; sessionHandle: string }> {
    const { collection, scope } = await this.deps.traces.openCollection(
      { record, holdsProof },
      TRAJECTORY_CAPABILITIES
    )
    const store = this.deps.events()
    if (!store) {
      throw new TraceObservationError('storage_unavailable')
    }
    const before = this.openGrant(collection)
    const held = await collectedTraceEvents(store, collection, {
      receivedSince: receivedSince(before.grant, this.deps.now())
    })
    // The read yielded: re-resolve the live grant before any row leaves. A closed
    // collection stays listed with closedAt, so existence alone proves nothing; the
    // grant must still be the same observing grant on the same active collection,
    // with the same scope handles its key derives. Rotation, revocation, closure,
    // scope change and deletion all fail here and no rows are returned.
    const control = this.deps.control()
    const current = control?.scope(before.grant.project, before.grant.agent)
    if (!control || !current || current.id !== before.grant.id || !isObserving(current)) {
      throw new TraceObservationError('collection_closed')
    }
    if (current.collection !== collection) {
      throw new TraceObservationError('collection_closed')
    }
    const active = control.collections(current.id).find(({ id }) => id === collection)
    if (!active || active.closedAt !== null) {
      throw new TraceObservationError('collection_closed')
    }
    if (
      this.deps.traces.storedName(collection, current.project) !== scope.project ||
      this.deps.traces.storedName(collection, record.sessionId) !== scope.session
    ) {
      throw new TraceObservationError('collection_closed')
    }
    return { events: held, project: scope.project, host: scope.host, sessionHandle: scope.session }
  }

  private lostEvents(collection: string): number {
    const events = this.deps.events()
    return events ? events.tally(collection).refused + events.sequences.missing(collection) : 0
  }

  /** Counting them reads the whole collection, and a pass asks once for each record. */
  private runBounds(collection: string): Map<string, string> | null {
    const events = this.deps.events()
    if (!events) {
      return null
    }
    const revision = events.revision(collection)
    const held = this.bounds.get(collection)
    if (held?.revision === revision) {
      return held.ofRun
    }
    const ofRun = events.runBounds(collection)
    this.bounds.set(collection, { revision, ofRun })
    return ofRun
  }

  private runName(collection: string, session: string): string {
    return this.deps.traces.storedName(collection, session)
  }

  private scopes(project: string) {
    return (
      this.deps
        .control()
        ?.scopes()
        .filter((scope) => scope.project === project) ?? []
    )
  }

  private openGrant(collection: string) {
    const control = this.deps.control()
    const grant = control?.scopes().find((scope) => scope.collection === collection)
    const openedAt =
      grant && control?.collections(grant.id).find(({ id }) => id === collection)?.openedAt
    if (!control || !grant || openedAt === undefined) {
      throw new TraceObservationError('collection_closed')
    }
    return { control, grant, openedAt }
  }
}
