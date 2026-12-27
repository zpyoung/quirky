// The person's pin/deny attestation for one collection, recorded and read at the service
// boundary. Only fingerprints are kept: plain output names never reach the store, and a
// collection whose key is gone can fingerprint nothing, so it refuses new attestations.

import type { TraceRetentionControlStanding } from '../../shared/trace-observation'
import { namedCollectionOf } from './collected-trace-events'
import type {
  TraceControlStore,
  TraceRetentionControlRecord,
  TraceScopeRecord
} from './trace-control-store'

export type SetRetentionControlInput = {
  project: string
  agent: string
  collection?: string
  sessionId?: string
  branch: string
  pinnedOutputs: readonly string[]
  deniedOutputs: readonly string[]
  expectedRevision: number
}

export type ClearRetentionControlInput = {
  project: string
  agent: string
  collection?: string
  sessionId?: string
  expectedRevision: number
}

export type RetentionControlOfInput = {
  project: string
  agent: string
  collection?: string
  sessionId?: string
}

/** A stored handle exactly as events carry it; anything else is a plain name to fingerprint. */
const HANDLE = /^fp:[0-9a-f]{32}$/

/**
 * The row key for a chat: a real session id fingerprints to its stored handle, and a
 * handle copied from a listing (the event scope session) is already that handle, so it
 * addresses the same row the chat's own cut reads. Run handles are never sessions.
 */
function sessionOf(
  host: RetentionControlHost,
  collection: string,
  sessionId: string | undefined
): string {
  if (sessionId === undefined) {
    return ''
  }
  return HANDLE.test(sessionId) ? sessionId : host.nameOf(collection, sessionId)
}

/** What recording an attestation needs from the service that owns the grant and its keys. */
export type RetentionControlHost = {
  scopeOf(
    project: string,
    agent: string
  ): Promise<{ control: TraceControlStore; grant: TraceScopeRecord }>
  keyOf(collection: string): Buffer
  nameOf(collection: string, given: string): string
  now(): number
}

/** The service parts recording an attestation needs, as one host. */
export type RetentionControlParts = {
  requireGrant(
    project: string,
    agent: string
  ): Promise<{ control: TraceControlStore; grant: TraceScopeRecord }>
  requireKey(collection: string): Buffer
  storedName(collection: string, given: string): string
}

export function retentionHostOf(
  service: RetentionControlParts,
  now: () => number
): RetentionControlHost {
  return {
    scopeOf: (project, agent) => service.requireGrant(project, agent),
    keyOf: (collection) => service.requireKey(collection),
    nameOf: (collection, given) => service.storedName(collection, given),
    now
  }
}

export function retentionStandingOf(
  row: TraceRetentionControlRecord
): TraceRetentionControlStanding {
  return {
    revision: row.revision,
    asOfMs: row.asOfMs,
    active: row.active,
    branch: row.branch,
    session: row.session === '' ? null : row.session,
    pinnedOutputs: row.pinnedOutputs,
    deniedOutputs: row.deniedOutputs
  }
}

/**
 * Records the attestation at the revision the caller saw. A closed collection refuses via
 * `keyOf`: its key is gone, so no handle recorded now could ever match its events.
 */
export async function recordRetentionControl(
  host: RetentionControlHost,
  input: SetRetentionControlInput
) {
  const { control, grant } = await host.scopeOf(input.project, input.agent)
  const collection = namedCollectionOf(control, grant, input.collection)
  host.keyOf(collection)
  // Fingerprint plain names exactly once; a handle copied from the listing stays as-is,
  // so recording can never double-hash a real handle into a name nothing matches.
  const handleOf = (given: string): string =>
    HANDLE.test(given) ? given : host.nameOf(collection, given)
  const session = sessionOf(host, collection, input.sessionId)
  const fingerprints = (names: readonly string[]): string[] => [
    ...new Set(names.map((name) => handleOf(name)))
  ]
  const record = control.setRetentionControl({
    collection,
    session,
    branch: handleOf(input.branch),
    asOfMs: host.now(),
    pinnedOutputs: fingerprints(input.pinnedOutputs),
    deniedOutputs: fingerprints(input.deniedOutputs),
    expectedRevision: input.expectedRevision
  })
  if (record === null) {
    return {
      status: 'conflict' as const,
      currentRevision: control.retentionControl(collection, session)?.revision ?? 0
    }
  }
  return { status: 'set' as const, control: retentionStandingOf(record) }
}

/**
 * Withdraws an attestation behind the revision fence: afterwards the sets are unknown
 * again (never silently empty), at the next revision, so stale writers conflict and
 * revision 0 can never be replayed.
 */
export async function clearRetentionControlRecord(
  host: RetentionControlHost,
  input: ClearRetentionControlInput
) {
  const { control, grant } = await host.scopeOf(input.project, input.agent)
  const collection = namedCollectionOf(control, grant, input.collection)
  const session = sessionOf(host, collection, input.sessionId)
  const record = control.clearRetentionControl({
    collection,
    session,
    asOfMs: host.now(),
    expectedRevision: input.expectedRevision
  })
  if (record === null) {
    return {
      status: 'conflict' as const,
      currentRevision: control.retentionControl(collection, session)?.revision ?? 0
    }
  }
  return { status: 'cleared' as const, control: retentionStandingOf(record) }
}

/** The current standing, tombstone included, or null when nothing was ever recorded. */
export async function retentionControlOfRecord(
  host: RetentionControlHost,
  input: RetentionControlOfInput
): Promise<TraceRetentionControlStanding> {
  const { control, grant } = await host.scopeOf(input.project, input.agent)
  const collection = namedCollectionOf(control, grant, input.collection)
  const session = sessionOf(host, collection, input.sessionId)
  const row = control.retentionControl(collection, session)
  return row ? retentionStandingOf(row) : null
}
