import {
  NESTED_WORKER_DEPTH_EXCEEDED_CODE,
  NESTED_WORKER_DEPTH_EXCEEDED_NEXT_STEPS,
  ROOT_DISPATCH_DEPTH,
  nestedWorkerDepthExceededMessage
} from '../../../../shared/nested-worker-depth'
import { OrchestrationError } from '../orchestration-error'
import { getWorkstreamWorkerHooks } from '../workstream-worker-hooks'
import { isEquivalentPaneKey } from './pane-key-match'
import type { OrchestrationDb } from './orchestration-db'
import type { QuirkySessionId } from '../../../../shared/quirky-session-address'
import type { DispatchContextRow, RemoteDispatchAttachmentRow } from '../types'
import { potentiallyLiveRemoteAttachmentSql } from './federation/remote-attachment-liveness'
import {
  DISPATCH_CONTEXT_COLUMN_LIST,
  REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST
} from './row-column-lists'

/**
 * Who is creating a dispatch row, for nesting-depth purposes.
 *
 * `system` is Quirky's own in-process coordinator loop, which is host-local code
 * rather than a CLI caller and is a root by construction. It is an internal
 * discriminated branch on purpose — never a caller-supplied value, or a worker
 * could claim to be the loop.
 */
export type DispatchCreator =
  | { kind: 'system' }
  | {
      kind: 'terminal'
      handle: string
      paneKey?: string
      /** Remote attachment matching requires the exact incarnation; local rows do not. */
      processIncarnation?: string
      /** A structured worker's bare Quirky session id, recorded beside its handle. */
      quirkySessionId?: QuirkySessionId | null
    }
  /** A structured session with no terminal handle, identified by its Quirky session id alone. */
  | { kind: 'session'; quirkySessionId: QuirkySessionId }

/** Creator identity to persist on a new row, so depth can later tell delegation from bookkeeping. */
export function recordedCreatorIdentity(creator: DispatchCreator): {
  creatorHandle: string | null
  creatorPaneKey: string | null
  creatorQuirkySessionId: QuirkySessionId | null
} {
  if (creator.kind === 'system') {
    return { creatorHandle: null, creatorPaneKey: null, creatorQuirkySessionId: null }
  }
  if (creator.kind === 'session') {
    return {
      creatorHandle: null,
      creatorPaneKey: null,
      creatorQuirkySessionId: creator.quirkySessionId
    }
  }
  return {
    creatorHandle: creator.handle,
    creatorPaneKey: creator.paneKey ?? null,
    creatorQuirkySessionId: creator.quirkySessionId ?? null
  }
}

/**
 * A row whose creator is its own assignee: a coordinator recording context against its own
 * terminal. Nothing was delegated, so it is not a nesting parent. Rows written before v37 record
 * no creator and keep counting, which is the pre-v37 answer and fails closed.
 */
export function isSelfCreatedDispatch(row: DispatchContextRow): boolean {
  if (row.creator_pane_key && row.assignee_pane_key) {
    return isEquivalentPaneKey(row.creator_pane_key, row.assignee_pane_key)
  }
  return row.creator_handle != null && row.creator_handle === row.assignee_handle
}

/**
 * Attachment states in which the worker may still be running.
 *
 * `start_unknown` means prompt delivery may have succeeded; `stopping` and
 * `stop_unknown` do not establish that the process exited. Loss of contact is
 * never evidence of process death — see docs/reference/ssh-execution-boundary.md.
 * An `unverifiable` worker must still count as a nesting parent.
 */
export class AmbiguousDispatchParentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AmbiguousDispatchParentError'
  }
}

/**
 * Depth of the deepest live role this caller currently holds.
 *
 * Why the maximum rather than the first match: one terminal process can hold a
 * local dispatch and a remote attachment at the same time, and the command
 * cannot say which role motivated it. Taking the maximum cannot undercount, so
 * it cannot let a deep worker pass as a shallow one.
 */
export function resolveCreatorDepth(this: OrchestrationDb, creator: DispatchCreator): number {
  if (creator.kind === 'system') {
    return ROOT_DISPATCH_DEPTH
  }

  const depths: number[] = []

  // Local rows match on handle/pane as they always have. process_incarnation is
  // nullable here and context-only dispatch stores null deliberately, so
  // requiring it would drop real parents.
  const local = findActiveDispatchForCreator.call(this, creator)
  if (local && !isSelfCreatedDispatch(local)) {
    depths.push(local.depth)
  }

  const attachments =
    creator.kind === 'terminal' ? findPotentiallyLiveAttachmentsForCreator.call(this, creator) : []
  for (const attachment of attachments) {
    depths.push(attachment.depth)
  }

  return depths.length > 0 ? Math.max(...depths) : ROOT_DISPATCH_DEPTH
}

/**
 * Proven creator Attempt identity; null when system-owned, absent, or ambiguous.
 * Throws when multiple live remote attachments match the same terminal identity.
 */
export function resolveCreatorDispatchId(
  this: OrchestrationDb,
  creator: DispatchCreator
): string | null {
  if (creator.kind === 'system') {
    return null
  }
  const own = findActiveDispatchForCreator.call(this, creator)
  // Why: a self-dispatch is not a parent Attempt, so it must not be stamped as the child's creator.
  const local = own && !isSelfCreatedDispatch(own) ? own : undefined
  const remote =
    creator.kind === 'terminal' ? findPotentiallyLiveAttachmentsForCreator.call(this, creator) : []
  if ((local ? 1 : 0) + remote.length !== 1) {
    return null
  }
  return local?.id ?? remote[0]?.dispatch_id ?? null
}

/** The live Dispatch this creator is itself working on, found the way its identity is recorded. */
function findActiveDispatchForCreator(
  this: OrchestrationDb,
  creator: Exclude<DispatchCreator, { kind: 'system' }>
): DispatchContextRow | undefined {
  if (creator.kind === 'terminal') {
    return this.findActiveDispatchForAssignee(creator.handle, creator.paneKey)
  }
  const row = this.db
    .prepare(
      `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts
       WHERE assignee_quirky_session_id = ? AND status IN ('pending', 'dispatched')
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(creator.quirkySessionId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The schema-pinned complete Dispatch projection returns one Dispatch row or undefined; the adapter exposes unknown.
  return row as DispatchContextRow | undefined
}

/**
 * Remote attachments matching this caller's pane AND exact process incarnation.
 *
 * Handle is deliberately not compared: identity survives handle remint and
 * nothing updates `remote_dispatch_attachments.terminal_handle` when it happens,
 * so a stored-handle predicate would reject a live federated parent. Pane
 * equivalence plus exact incarnation is what remote authority already uses.
 */
function findPotentiallyLiveAttachmentsForCreator(
  this: OrchestrationDb,
  creator: Extract<DispatchCreator, { kind: 'terminal' }>
): RemoteDispatchAttachmentRow[] {
  if (!creator.paneKey || !creator.processIncarnation) {
    return []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The schema-pinned attachment projection returns RemoteDispatchAttachmentRow rows; the adapter exposes unknown.
  const rows = this.db
    .prepare(
      `SELECT ${REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST} FROM remote_dispatch_attachments
       WHERE process_incarnation = ?
         AND pane_key IS NOT NULL
         AND ${potentiallyLiveRemoteAttachmentSql()}`
    )
    .all(creator.processIncarnation) as RemoteDispatchAttachmentRow[]

  const matches = rows.filter(
    (row) => row.pane_key !== null && isEquivalentPaneKey(row.pane_key, creator.paneKey as string)
  )

  // Two live attachments for one identity is an anomaly, not a depth question.
  // Surface it rather than silently picking one.
  if (matches.length > 1) {
    throw new AmbiguousDispatchParentError(
      `Terminal ${creator.handle} matches ${matches.length} live remote attachments; cannot establish nesting depth.`
    )
  }
  return matches
}

/**
 * Depth to stamp on a row this creator is about to make, rejecting over-cap.
 *
 * Every path that mints a live worker goes through here, so the cap cannot be
 * skipped by adding a new spawn verb.
 */
export function resolveChildDispatchDepth(
  this: OrchestrationDb,
  creator: DispatchCreator,
  maxDepth: number
): number {
  const childDepth = this.resolveCreatorDepth(creator) + 1
  if (childDepth > maxDepth) {
    throw new OrchestrationError(
      NESTED_WORKER_DEPTH_EXCEEDED_CODE,
      nestedWorkerDepthExceededMessage(childDepth, maxDepth),
      { effectsApplied: false, nextSteps: [...NESTED_WORKER_DEPTH_EXCEEDED_NEXT_STEPS] }
    )
  }
  return childDepth
}

export const LIVE_WORKER_STATES: ReadonlySet<string> = new Set([
  'starting',
  'ready',
  'start_unknown',
  'stopping',
  'stop_unknown'
])
const LIVE_WORKER_STATES_SQL = `(${[...LIVE_WORKER_STATES].map((state) => `'${state}'`).join(', ')})`

/**
 * Worker dispatches of this Run that still hold a worker: local rows by worker state, and
 * home-side federated rows (which carry no state of their own) by an open Dispatch whose worker
 * state, where one is recorded, is live. One federated dispatch has both rows, so ids are unioned.
 */
export function countLiveWorkstreamDispatches(db: OrchestrationDb, runId: string): number {
  const row = db.db
    .prepare(
      `SELECT COUNT(*) AS live FROM (
         SELECT worker.dispatch_id FROM worker_dispatches AS worker
           JOIN dispatch_contexts AS dispatch ON dispatch.id = worker.dispatch_id
          WHERE dispatch.run_id = ? AND worker.state IN ${LIVE_WORKER_STATES_SQL}
         UNION
         SELECT federated.dispatch_id FROM federated_dispatches AS federated
           JOIN dispatch_contexts AS dispatch ON dispatch.id = federated.dispatch_id
           LEFT JOIN worker_dispatches AS worker ON worker.dispatch_id = federated.dispatch_id
          WHERE dispatch.run_id = ? AND dispatch.status IN ('pending', 'dispatched')
            AND (worker.state IS NULL OR worker.state IN ${LIVE_WORKER_STATES_SQL})
       )`
    )
    .get(runId, runId)
  const live = row?.live
  if (typeof live !== 'number') {
    throw new Error('live workstream dispatch count query returned no count')
  }
  return live
}

/**
 * Refuses a new worker when the Run's workstream is already at its worker cap. A Run outside any
 * workstream is never refused. A helper, started by one of the Run's workers, is refused one slot
 * early, so helpers can never take the last slot from the orchestrator's own worker starts.
 * Distinct from the nesting cap in resolveChildDispatchDepth.
 */
export function assertWorkstreamWorkerCapacity(
  db: OrchestrationDb,
  runId: string,
  { helper = false }: { helper?: boolean } = {}
): void {
  const workstream = getWorkstreamWorkerHooks().workstreamForRun(runId)
  if (!workstream) {
    return
  }
  const live = countLiveWorkstreamDispatches(db, runId)
  if (helper && live >= workstream.workerCap - 1) {
    throw new OrchestrationError(
      'workstream_worker_cap',
      `This workstream allows ${workstream.workerCap} live workers and keeps one of them for its orchestrator, and ${live} are running, so a helper cannot start now. Finish the work yourself or wait for a worker to finish. No effects were applied.`,
      { effectsApplied: false, workerCap: workstream.workerCap, liveWorkers: live }
    )
  }
  if (live >= workstream.workerCap) {
    throw new OrchestrationError(
      'workstream_worker_cap',
      `This workstream allows ${workstream.workerCap} live workers and ${live} are running. Release or wait for one to finish before starting another. No effects were applied.`,
      { effectsApplied: false, workerCap: workstream.workerCap, liveWorkers: live }
    )
  }
}

export type DispatchDepthMethods = {
  resolveCreatorDepth: typeof resolveCreatorDepth
  resolveCreatorDispatchId: typeof resolveCreatorDispatchId
  resolveChildDispatchDepth: typeof resolveChildDispatchDepth
}

export function attachDispatchDepth(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    resolveCreatorDepth,
    resolveCreatorDispatchId,
    resolveChildDispatchDepth
  })
}
