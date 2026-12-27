import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { TraceControlStore, TraceScopeRecord } from './trace-control-store'
import { traceCoverage, type TraceCoverage } from './trace-event-page'
import type { TraceEventStore } from './trace-event-store'
import { TraceObservationError } from './trace-observation-error'
import { traceFingerprint } from './trace-event-sanitizer'
import { isObserving } from './trace-observation-status'
import type { RetentionAdviceInput } from './trace-retention-advice'

const PAGE = 256

/** One collection as a derived view needs it: each event once, in the order it was last revised. */
export type CollectedTrace = {
  collection: string
  events: TrajectoryEvent[]
  /** What these events call the chat that was asked for. Null for a whole project. */
  session: string | null
  coverage: TraceCoverage
  /** The grant no longer observes this collection (stopped, rotated or closed): history stays readable by a person, but no current advice may rest on it. */
  revoked: boolean
  /** The person's recorded pin/deny attestation for this collection and session scope, when one exists. */
  pinEvidence: RetentionAdviceInput['pinEvidence']
  pinRevision: number | null
  pinAsOfMs: number | null
  /** The attestation branch as events carry it (fingerprinted); null when the collection key is gone. */
  pinBranch: string | null
}

/** Whether this is the end of a turn that was under way when its collection began. What it did before
 *  is in no event, and no sequence shows the hole. */
export function endsPartlyCollectedTurn({ coverage, ...event }: TrajectoryEvent): boolean {
  return (
    event.type === 'settlement' &&
    event.target === 'turn' &&
    coverage.missing.includes('capture_started_late')
  )
}

/** The newest listed collection under the current grant, or null when it is gone or the grant rotated. */
export function collectionStanding(
  control: TraceControlStore,
  grant: TraceScopeRecord,
  collection: string
): { revoked: boolean } | null {
  const current = control.scope(grant.project, grant.agent)
  if (!current || current.id !== grant.id) {
    return null
  }
  const record = control.collections(current.id).find(({ id }) => id === collection)
  return record ? { revoked: !isObserving(current) || record.closedAt !== null } : null
}

/** The named collection of a grant, or the newest when none is named. */
export function namedCollectionOf(
  control: TraceControlStore,
  grant: TraceScopeRecord,
  named: string | undefined
): string {
  const collection = named
    ? control.collections(grant.id).find(({ id }) => id === named)
    : control.collections(grant.id)[0]
  if (!collection) {
    throw new TraceObservationError('collection_closed')
  }
  return collection.id
}

/** One collection for a report, rechecked against the current grant after the read itself. */
export async function collectTrace(
  store: TraceEventStore,
  control: TraceControlStore | null,
  grant: TraceScopeRecord,
  collection: string,
  session: string | null,
  { run, receivedSince = 0 }: { run?: string; receivedSince?: number } = {}
) {
  const events = await collectedTraceEvents(store, collection, { run, receivedSince })
  // An erase during the read takes back what was read; closure and policy are rechecked after it.
  const standing = control === null ? null : collectionStanding(control, grant, collection)
  if (standing === null) {
    throw new TraceObservationError('collection_closed')
  }
  return {
    collection,
    events,
    session,
    coverage: traceCoverage(store, collection),
    revoked: standing.revoked,
    pinEvidence: null,
    pinRevision: null,
    pinAsOfMs: null,
    pinBranch: null
  }
}

/** Every event of a collection, or of one run in it, that came since a time, with its context. Read in
 *  steps that let other work go on. */
export async function collectedTraceEvents(
  store: TraceEventStore,
  collection: string,
  { receivedSince = 0, run }: { receivedSince?: number; run?: string } = {}
): Promise<TrajectoryEvent[]> {
  const events: TrajectoryEvent[] = []
  let position = store.positionBefore(collection, receivedSince)
  for (;;) {
    const page = store.after(collection, position, { limit: PAGE, run, receivedSince })
    position = page.at(-1)?.position ?? position
    for (const { event } of store.withContexts(collection, page)) {
      events.push(event)
    }
    if (page.length < PAGE) {
      break
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const newest = new Map(events.map((event, at) => [event.id, at]))
  // One that was revised during the read is here twice.
  return events.filter((event, at) => newest.get(event.id) === at)
}

/** The attestation for one collection and session scope, as collection evidence fields. */
export function retentionEvidenceOf(
  control: TraceControlStore | null,
  collection: string,
  session: string | null
) {
  const row = control?.retentionControl(collection, session ?? '')
  if (!row) {
    return { pinEvidence: null, pinRevision: null, pinAsOfMs: null, pinBranch: null }
  }
  const key = control?.collectionKey(collection)
  return {
    pinEvidence: {
      pinnedOutputs: new Set(row.pinnedOutputs),
      deniedOutputs: new Set(row.deniedOutputs)
    },
    pinRevision: row.revision,
    pinAsOfMs: row.asOfMs,
    pinBranch: key ? traceFingerprint(key, row.branch) : null
  }
}

/** One collection for a report, with its owner's retention attestation attached. */
export async function collectedTraceOf(
  store: TraceEventStore | null,
  control: TraceControlStore | null,
  grant: TraceScopeRecord,
  collection: string,
  session: string | null,
  options: { run?: string; receivedSince: number }
) {
  if (!store) {
    throw new TraceObservationError('storage_unavailable')
  }
  const trace = await collectTrace(store, control, grant, collection, session, options)
  return { ...trace, ...retentionEvidenceOf(control, collection, session) }
}
