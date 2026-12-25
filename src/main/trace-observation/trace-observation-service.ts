import { createHmac } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as otherWork } from 'node:timers/promises'
import {
  negotiateTrajectory,
  readTrajectoryEvent,
  TRAJECTORY_CAPABILITIES,
  type TrajectoryAgreement,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type {
  TraceObservationRefusal,
  TraceObservationScope,
  TraceObservationStatus,
  TraceReceipt
} from '../../shared/trace-observation'
import {
  HOST_TRACE_STORE,
  TraceControlStore,
  type TraceScopeRecord,
  type TraceScopeSettings
} from './trace-control-store'
import { staleReason } from './trace-event-time'
import { TraceEventStore, type TraceTally } from './trace-event-store'
import {
  createTraceSanitizer,
  traceFingerprint,
  type TraceScopeHandles
} from './trace-event-sanitizer'
import {
  placeTraceSession,
  projectWorkspaces,
  refusePlace,
  type TraceCatalogSource,
  traceBranchName,
  type TraceSessionPlace
} from './trace-session-scope'
import { rawWorkspaceId } from '../plugins/plugin-session-workspaces'
import type { TraceStoreAdapter } from './trace-store-adapter'
import { TraceStoreDispatch } from './trace-store-dispatch'
import { forgetEmptyCollections, receivedSince, removePastLimits } from './trace-history-limits'
import { describeTraceScope, isObserving } from './trace-observation-status'

const SWEEP_INTERVAL_MS = 5 * 60_000

export class TraceObservationError extends Error {
  constructor(readonly refusal: TraceObservationRefusal) {
    super(refusal)
    this.name = 'TraceObservationError'
  }
}

/** A session the dispatcher verified on this host. */
export type TraceSessionCaller = {
  record: Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'location'>
  /** The request carried the proof that only the session's own processes hold. */
  holdsProof: boolean
}

export type TraceOpening = {
  collection: string
  /** Write these in `scope` and nothing else for project, host and session. */
  scope: TraceScopeHandles
  agreement: TrajectoryAgreement
}

export type TraceReadQuery = {
  collection?: string
  run?: string
  cursor?: string
  limit: number
}

export type TracePage =
  | {
      status: 'page'
      collection: string
      policyVersion: number
      events: TrajectoryEvent[]
      cursor: string
      more: boolean
      /** What the collection had but this page can't show. */
      coverage: Pick<TraceTally, 'refused' | 'removed'> & { missing: number }
    }
  | { status: 'reset'; reason: 'unknown_cursor' }

export type TraceEnableRequest = TraceScopeSettings & { project: string; agent: string }

export type TraceObservationDeps = {
  directory: string
  /** Names this host in events. */
  hostId: () => Promise<string>
  /** What consent is bound to. It changes when the data is copied to another machine. */
  consentHost: () => Promise<string>
  catalog: TraceCatalogSource
  now?: () => number
  callTimeoutMs?: number
}

type Admission = { grant: TraceScopeRecord & { collection: string }; place: TraceSessionPlace }

/**
 * The one way in and out for trajectory events on this host. Off until a person enables one project
 * and agent. Until then it creates no file.
 */
export class TraceObservationService {
  private readonly now: () => number
  private readonly dispatch: TraceStoreDispatch
  private control: TraceControlStore | null = null
  private events: TraceEventStore | null = null
  private opening: Promise<void> | null = null
  private purging: Promise<void> = Promise.resolve()
  private sweepTimer: NodeJS.Timeout | null = null
  private closed = false

  constructor(private readonly deps: TraceObservationDeps) {
    this.now = deps.now ?? Date.now
    this.dispatch = new TraceStoreDispatch({
      control: () => this.control,
      events: () => this.openEvents(),
      now: this.now,
      callTimeoutMs: deps.callTimeoutMs
    })
  }

  /** Resumes deletions a quit or crash cut short, and applies limits that passed meanwhile. */
  async start(): Promise<void> {
    this.sweepTimer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS)
    this.sweepTimer.unref()
    await this.sweep()
  }

  stop(): void {
    this.closed = true
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
    }
    this.dispatch.stop()
    this.control?.close()
    this.events?.close()
    this.control = null
    this.events = null
  }

  connectStore(adapter: TraceStoreAdapter): () => void {
    if (adapter.id === HOST_TRACE_STORE) {
      throw new Error('trace_store_already_connected')
    }
    return this.dispatch.connect(adapter)
  }

  /** Resolves when no store has a call out. */
  settled(): Promise<void> {
    return this.dispatch.settled()
  }

  async enable({
    project,
    agent,
    ...settings
  }: TraceEnableRequest): Promise<TraceObservationScope> {
    const workspaces = projectWorkspaces(project, await this.deps.catalog())
    if (!workspaces) {
      throw new TraceObservationError('project_not_found')
    }
    const named = {
      ...settings,
      workspaces: settings.workspaces && settings.workspaces.map(rawWorkspaceId),
      holdouts: settings.holdouts.map(rawWorkspaceId),
      branches: settings.branches && settings.branches.map(traceBranchName)
    }
    // A mistyped holdout would otherwise be collected without a word.
    if ([...(named.workspaces ?? []), ...named.holdouts].some((id) => !workspaces.includes(id))) {
      throw new TraceObservationError('workspace_not_found')
    }
    if (settings.exportTo.some((id) => !this.dispatch.isConnected(id))) {
      throw new TraceObservationError('store_not_found')
    }
    const control = await this.openControl({ create: true })
    if (!control) {
      throw new TraceObservationError('storage_unavailable')
    }
    control.enable(project, agent, named, this.now())
    this.applyLimits()
    return this.describe(control, project, agent)
  }

  /** Ends collection, exports and agents' access now. History stays for a person to read or erase. */
  async stopCollecting(project: string, agent: string): Promise<TraceObservationScope> {
    const { control, grant } = await this.requireGrant(project, agent)
    control.stop(grant.id, this.now())
    this.dispatch.abortCalls()
    return this.describe(control, project, agent)
  }

  /** Deletes history everywhere it went. Collection keeps its on or off state, with new identifiers.
   *  Waits for this host's copy, or with `waitMs` at most that long for every copy. */
  async erase(project: string, agent: string, waitMs = 0): Promise<TraceObservationScope> {
    const { control, grant } = await this.requireGrant(project, agent)
    control.erase(grant, this.now())
    const purged = this.purgeHost()
    this.dispatch.wakeForErase()
    await (waitMs > 0
      ? Promise.race([
          Promise.all([purged, this.dispatch.settled()]),
          new Promise<void>((resolve) => setTimeout(resolve, waitMs).unref())
        ])
      : purged)
    if (this.closed) {
      throw new TraceObservationError('storage_unavailable')
    }
    return this.describe(control, project, agent)
  }

  async status(project?: string): Promise<TraceObservationStatus> {
    const control = await this.openControl()
    const scopes = (control?.scopes() ?? []).filter(
      (scope) => project === undefined || scope.project === project
    )
    return {
      scopes: control
        ? scopes.map((scope) =>
            describeTraceScope(scope, control, this.openEvents(), this.dispatch)
          )
        : []
    }
  }

  async openCollection(caller: TraceSessionCaller, offer: unknown): Promise<TraceOpening> {
    const { grant, place } = await this.admit(caller)
    const agreement = negotiateTrajectory(offer, TRAJECTORY_CAPABILITIES)
    if (agreement.eventVersion === null) {
      throw new TraceObservationError('version_unsupported')
    }
    return {
      collection: grant.collection,
      scope: await this.handles(this.requireKey(grant.collection), place),
      agreement
    }
  }

  /** What a chat's own process may fingerprint with. Observe's own fingerprints can't be made with it. */
  captureKey(collection: string): string {
    return createHmac('sha256', this.requireKey(collection)).update('capture').digest('hex')
  }

  async ingest(
    caller: TraceSessionCaller,
    collection: string,
    batch: readonly unknown[]
  ): Promise<TraceReceipt[]> {
    const hostId = await this.deps.hostId()
    const { grant, place } = await this.admit(caller)
    if (grant.collection !== collection) {
      throw new TraceObservationError('collection_closed')
    }
    const control = this.control
    const events = this.openEvents()
    if (!control || !events) {
      throw new TraceObservationError('storage_unavailable')
    }
    // Consent can end while `admit` waits. The key goes with it, and nothing below waits.
    const key = this.requireKey(collection)
    const openedAt = control.collections(grant.id).find(({ id }) => id === collection)?.openedAt
    if (openedAt === undefined) {
      throw new TraceObservationError('collection_closed')
    }
    const handles = scopeHandles(key, hostId, place)
    const sanitize = createTraceSanitizer(key, handles)
    const receive = (): TraceReceipt[] => {
      // Before the first event, so what the limits remove while a store is left alone is counted.
      grant.exportTo.forEach((store) => events.exports.begin(store, collection))
      const results = batch.map((value): TraceReceipt => {
        const read = readTrajectoryEvent(value)
        if (read.status !== 'read') {
          return { status: read.status, reason: read.reason }
        }
        const { scope, id } = read.event
        if (
          scope.project !== handles.project ||
          scope.host !== handles.host ||
          scope.session !== handles.session
        ) {
          return { status: 'rejected', reason: 'scope_mismatch' }
        }
        const event = sanitize(read.event)
        events.sequences.see(collection, event)
        const tag = control.tombstoneTag(grant.project, id)
        const stale = control.isTombstoned(tag)
          ? 'erased'
          : staleReason(read.event, { erasedThrough: grant.erasedThrough, openedAt }, this.now())
        if (stale) {
          return { status: 'rejected', reason: stale }
        }
        // Redaction can make a raw name equal a handle, and one unreadable row would block every read.
        return readTrajectoryEvent(event).status === 'read'
          ? events.hold(collection, event, tag, this.now())
          : { status: 'rejected', reason: 'malformed_event' }
      })
      events.countRefused(
        collection,
        results.filter(({ status }) => status === 'rejected' || status === 'skipped').length
      )
      events.sequences.noteStored()
      return results
    }
    try {
      const receipts = events.transact(receive)
      this.applyLimits(grant)
      this.dispatch.wake()
      return receipts
    } catch (error) {
      console.warn('[trace-observation] events were not stored:', failureName(error))
      throw new TraceObservationError('storage_unavailable')
    }
  }

  /** A session reads only its own project, and only while its grant is on. */
  async readAsSession(
    caller: TraceSessionCaller,
    project: string | undefined,
    query: TraceReadQuery
  ): Promise<TracePage> {
    const { grant, place } = await this.admit(caller)
    if (project !== undefined && project !== place.project) {
      throw new TraceObservationError('cross_project')
    }
    if (query.collection !== undefined && query.collection !== grant.collection) {
      throw new TraceObservationError('collection_closed')
    }
    this.requireKey(grant.collection)
    return this.page(grant, grant.collection, query)
  }

  /** A person can also read what a stopped grant left behind. */
  async readAsPerson(project: string, agent: string, query: TraceReadQuery): Promise<TracePage> {
    const { control, grant } = await this.requireGrant(project, agent)
    const collections = control.collections(grant.id)
    const collection = query.collection
      ? collections.find(({ id }) => id === query.collection)
      : collections[0]
    if (!collection) {
      throw new TraceObservationError('collection_closed')
    }
    return this.page(grant, collection.id, query)
  }

  private page(grant: TraceScopeRecord, collection: string, query: TraceReadQuery): TracePage {
    const from = query.cursor === undefined ? 0 : cursorPosition(query.cursor, collection)
    if (from === null) {
      return { status: 'reset', reason: 'unknown_cursor' }
    }
    const events = this.openEvents()
    if (!events) {
      throw new TraceObservationError('storage_unavailable')
    }
    const rows = events.after(collection, from, {
      limit: query.limit + 1,
      run: query.run,
      receivedSince: receivedSince(grant, this.now())
    })
    const shown = rows.slice(0, query.limit)
    const { refused, removed } = events.tally(collection)
    return {
      status: 'page',
      collection,
      policyVersion: grant.policyVersion,
      events: shown.map(({ event }) => event),
      cursor: `${collection}.${shown.at(-1)?.position ?? from}`,
      more: rows.length > shown.length,
      coverage: { refused, removed, missing: events.sequences.missing(collection) }
    }
  }

  private async admit(caller: TraceSessionCaller): Promise<Admission> {
    if (!caller.holdsProof) {
      throw new TraceObservationError('session_unproven')
    }
    // Asked first, so a chat that nobody observes never reads the catalog.
    const control = await this.openControl()
    const { provider } = caller.record
    if (!control?.scopes().some((scope) => scope.agent === provider && isObserving(scope))) {
      throw new TraceObservationError('not_enabled')
    }
    const place = placeTraceSession(caller.record, await this.deps.catalog())
    if (!place) {
      throw new TraceObservationError('scope_unresolved')
    }
    const grant = (await this.openControl())?.scope(place.project, place.agent)
    if (!grant || !isObserving(grant)) {
      throw new TraceObservationError('not_enabled')
    }
    const refusal = refusePlace(place, grant)
    if (refusal) {
      throw new TraceObservationError(refusal)
    }
    return { grant, place }
  }

  private async requireGrant(
    project: string,
    agent: string
  ): Promise<{ control: TraceControlStore; grant: TraceScopeRecord }> {
    const control = await this.openControl()
    const grant = control?.scope(project, agent)
    if (!control || !grant) {
      throw new TraceObservationError('not_enabled')
    }
    return { control, grant }
  }

  private requireKey(collection: string): Buffer {
    const key = this.control?.collectionKey(collection)
    if (!key) {
      throw new TraceObservationError('collection_closed')
    }
    return key
  }

  private async handles(key: Buffer, place: TraceSessionPlace): Promise<TraceScopeHandles> {
    return scopeHandles(key, await this.deps.hostId(), place)
  }

  private async sweep(): Promise<void> {
    try {
      if (await this.openControl()) {
        await this.purgeHost()
        this.applyLimits()
        if (this.control && this.events) {
          forgetEmptyCollections(this.control, this.events)
        }
        this.events?.discardDeletedBytes()
        this.control?.discardDeletedKeys()
        this.dispatch.wake()
      }
    } catch (error) {
      console.warn('[trace-observation] the sweep failed:', failureName(error))
    }
  }

  /** One run at a time. A failed deletion stays pending and is no error here. */
  private purgeHost(): Promise<void> {
    this.purging = this.purging.then(async () => {
      try {
        await this.purgePending()
      } catch (error) {
        console.warn('[trace-observation] a deletion is still pending:', failureName(error))
      }
    })
    return this.purging
  }

  private async purgePending(): Promise<void> {
    for (const purge of this.control?.pendingPurges(HOST_TRACE_STORE) ?? []) {
      const { control } = this
      control?.notePurgeAttempt(purge.id, HOST_TRACE_STORE)
      const events = this.openEvents()
      if (!control || !events) {
        control?.notePurgeFailure(purge.id, HOST_TRACE_STORE, 'offline')
        return
      }
      try {
        // Buried first, so a retry that arrives after the delete is still refused.
        while (events.eraseSome(purge.collections, (tags) => control.bury(purge.scope, tags))) {
          await otherWork()
          if (this.closed) {
            return
          }
        }
        events.purge(purge.collections)
        control.discardDeletedKeys()
        control.acknowledgePurge(purge.id, HOST_TRACE_STORE, this.now())
      } catch (error) {
        console.warn('[trace-observation] a deletion is still pending:', failureName(error))
        control.notePurgeFailure(purge.id, HOST_TRACE_STORE, 'failed')
      }
    }
  }

  private applyLimits(only?: TraceScopeRecord): void {
    const { control } = this
    const events = control && this.openEvents()
    if (control && events) {
      removePastLimits(control, events, only ? [only] : control.scopes(), this.now())
    }
  }

  private async openControl({ create = false } = {}): Promise<TraceControlStore | null> {
    if (!this.control && !this.closed) {
      const path = join(this.deps.directory, 'control.sqlite')
      if (!create && !existsSync(path)) {
        return null
      }
      this.opening ??= this.deps
        .consentHost()
        .then((consentHost) => {
          if (!this.closed) {
            this.control = TraceControlStore.open(path, consentHost, this.now())
          }
        })
        .finally(() => {
          this.opening = null
        })
      try {
        await this.opening
      } catch (error) {
        console.warn('[trace-observation] grants could not be read:', failureName(error))
        throw new TraceObservationError('storage_unavailable')
      }
    }
    return this.control
  }

  private openEvents(): TraceEventStore | null {
    if (!this.events && !this.closed) {
      try {
        this.events = TraceEventStore.open(join(this.deps.directory, 'events.sqlite'))
        // This storage may have missed an erase while it was offline.
        void this.purgeHost()
      } catch (error) {
        console.warn('[trace-observation] event storage is offline:', failureName(error))
      }
    }
    return this.events
  }

  private describe(
    control: TraceControlStore,
    project: string,
    agent: string
  ): TraceObservationScope {
    const scope = control.scope(project, agent)
    if (!scope) {
      throw new TraceObservationError('not_enabled')
    }
    return describeTraceScope(scope, control, this.openEvents(), this.dispatch)
  }
}

function scopeHandles(key: Buffer, hostId: string, place: TraceSessionPlace): TraceScopeHandles {
  return {
    project: traceFingerprint(key, place.project),
    host: traceFingerprint(key, hostId),
    session: traceFingerprint(key, place.sessionId)
  }
}

function cursorPosition(cursor: string, collection: string): number | null {
  const position = cursor.startsWith(`${collection}.`) ? cursor.slice(collection.length + 1) : ''
  return /^\d{1,15}$/.test(position) ? Number(position) : null
}

/** An error's message can quote what was being written, so only its name is logged. */
function failureName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown'
}
