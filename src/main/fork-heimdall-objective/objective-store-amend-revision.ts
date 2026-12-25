import type { ObjectiveRevisionStatus } from '../../shared/fork-heimdall-objective/detail-types'
import {
  PlannerReportSchema,
  assertPlannerTaskWithinDispatchSnapshotCap,
  type ObjectivePlanTask
} from '../../shared/fork-heimdall-objective/plan-schema'
import {
  RevisionAmendmentPatchSchema,
  applyRevisionAmendmentPatch,
  changedAmendmentTasks,
  revisionAmendmentTouchedTaskKeys,
  unknownAmendmentDropTaskKeys
} from '../../shared/fork-heimdall-objective/revision-amendment'
import type Database from '../sqlite/sync-database'
import type { ObjectiveDatabase } from './objective-database'
import { runObjectiveMutation } from './objective-database-transaction'
import {
  naturalId,
  parseJson,
  type AmendRevisionArgs,
  type RevisionAmendmentResult
} from './objective-store-data'
import { oneRow } from './objective-store-queries'
import {
  amendRequirementMappings,
  revisionHasMappings
} from './objective-store-requirement-mappings'

/**
 * Corrects an approved plan revision in place: the revision keeps its id and `approved` status, so
 * nothing it dispatched projects as `replanned`, while tasks the patch changes are updated and reset
 * to `pending` for redispatch. A task it does not name, or repeats unchanged, stays as it is. A node that
 * succeeded or is still in flight cannot be dropped — only one whose dispatch already failed can.
 */
export function amendObjectiveRevision(
  database: ObjectiveDatabase,
  args: AmendRevisionArgs
): RevisionAmendmentResult {
  return runObjectiveMutation(database, (db) => amendObjectiveRevisionInTransaction(db, args))
}

/**
 * The amendment body, taking an already-open connection so a caller that must apply an amendment
 * alongside other writes (e.g. a plan patch's own status transition) can share its transaction
 * instead of nesting one.
 */
export function amendObjectiveRevisionInTransaction(
  db: Database.Database,
  args: AmendRevisionArgs
): RevisionAmendmentResult {
  const patch = RevisionAmendmentPatchSchema.parse(args.patch)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: node:sqlite returns an untyped row; plan_revision's status/payload_json columns are written only by this store to match ObjectiveRevisionStatus and JSON text.
  const revision = db
    .prepare(
      'SELECT status, digest, payload_json FROM plan_revision WHERE id = ? AND watcher_id = ?'
    )
    .get(args.revisionId, args.watcherId) as
    | { status: ObjectiveRevisionStatus; digest: string; payload_json: string }
    | undefined
  if (!revision) {
    throw new Error('Plan revision was not found for amendment')
  }
  if (revision.status !== 'approved') {
    throw new Error(`Plan revision cannot be amended from ${revision.status}`)
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: node:sqlite returns an untyped row; revision_amendment.ordinal is written only by this store as an integer.
  const replay = db
    .prepare('SELECT ordinal FROM revision_amendment WHERE revision_id = ? AND digest = ?')
    .get(args.revisionId, patch.digest) as { ordinal: number } | undefined
  const currentReport = parseJson(PlannerReportSchema, revision.payload_json, 'plan payload')
  const currentPlan = currentReport.plan
  const touchedTaskKeys = revisionAmendmentTouchedTaskKeys(currentPlan, patch)
  const changesNothing =
    touchedTaskKeys.length === 0 &&
    revisionHasMappings(db, args.revisionId, args.requirementMappings ?? [])
  if (
    replay &&
    (args.replayOfAppliedPatch ?? (revision.digest === patch.digest && changesNothing))
  ) {
    return {
      ok: true,
      revisionId: args.revisionId,
      digest: patch.digest,
      ordinal: replay.ordinal,
      replayed: true
    }
  }

  // reviews are keyed by the digest, so a repeated one would wait for verdicts this deletes
  if (replay || patch.digest === revision.digest || patch.digest === args.activatedDigest) {
    return {
      ok: false,
      reason: 'digest-in-use',
      detail:
        args.replayOfAppliedPatch === undefined
          ? `this revision already had the digest ${patch.digest}. Send the change again with a new patch.digest (for skip-node, another rationale)`
          : 'this repair repeats one that was already applied. Propose a different change'
    }
  }

  const frozenTaskKeys = new Set(args.frozenTaskKeys ?? [])
  for (const task of patch.upsertTasks) {
    if (frozenTaskKeys.has(task.taskKey)) {
      return { ok: false, reason: 'changes-frozen-node', taskKey: task.taskKey }
    }
  }
  for (const taskKey of patch.dropTaskKeys) {
    if (frozenTaskKeys.has(taskKey)) {
      return { ok: false, reason: 'changes-frozen-node', taskKey }
    }
  }

  // applying it would start a new repair episode, so repeating it could go on without end
  if (args.replayOfAppliedPatch !== undefined && changesNothing) {
    return {
      ok: false,
      reason: 'changes-nothing',
      detail:
        'the plan already says all of this, so no task would run again. Change or replace a task, or add one'
    }
  }

  const unknownDrops = unknownAmendmentDropTaskKeys(currentPlan, patch)
  if (unknownDrops.length > 0) {
    throw new Error(`Amendment cannot drop unknown task key ${unknownDrops[0]}`)
  }

  // a plan row only ever records a *successful* dispatch; an in-flight node has none either, so
  // the caller-supplied ledger read is the only signal that distinguishes it from a failed one
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: node:sqlite returns untyped rows; plan_node.task_key is written only by this store as a string.
  const dispatchedNodeRows = db
    .prepare('SELECT task_key FROM plan_node WHERE revision_id = ? AND dispatch_id IS NOT NULL')
    .all(args.revisionId) as { task_key: string }[]
  const succeededTaskKeys = new Set(dispatchedNodeRows.map((row) => row.task_key))
  const inFlightTaskKeys = new Set(args.inFlightTaskKeys ?? [])
  for (const taskKey of patch.dropTaskKeys) {
    if (succeededTaskKeys.has(taskKey)) {
      return { ok: false, reason: 'drops-succeeded-node', taskKey }
    }
    if (inFlightTaskKeys.has(taskKey)) {
      return { ok: false, reason: 'drops-in-flight-node', taskKey }
    }
  }

  for (const task of patch.upsertTasks) {
    assertPlannerTaskWithinDispatchSnapshotCap(task)
  }

  const amended = applyRevisionAmendmentPatch(currentPlan, patch)
  if (!amended.ok) {
    return amended
  }
  const requirementRefusal = amendRequirementMappings(db, {
    watcherId: args.watcherId,
    revisionId: args.revisionId,
    previousPlan: currentPlan,
    nextPlan: amended.plan,
    declared: args.requirementMappings,
    keepCoverage: args.keepRequirementCoverage === true
  })
  if (requirementRefusal) {
    return requirementRefusal
  }

  // preserve the stored planner assumptions across the rewrite, same as mergeAssumptionsOntoRevision:
  // a dropped task can no longer be depended on, so its key falls out of dependentTaskKeys
  const amendedTaskKeys = new Set(amended.plan.map((task) => task.taskKey))
  const assumptions = currentReport.assumptions?.map((assumption) => ({
    ...assumption,
    dependentTaskKeys: assumption.dependentTaskKeys.filter((taskKey) =>
      amendedTaskKeys.has(taskKey)
    )
  }))

  // omit `assumptions` entirely for a legacy report that never declared it, so plan-lint's
  // missing-assumptions check still fires instead of reading a falsely-declared empty list
  const amendedPayload =
    assumptions === undefined ? { plan: amended.plan } : { plan: amended.plan, assumptions }

  db.prepare(
    'UPDATE plan_revision SET payload_json = ?, digest = ? WHERE id = ? AND watcher_id = ?'
  ).run(JSON.stringify(amendedPayload), patch.digest, args.revisionId, args.watcherId)
  db.prepare('DELETE FROM review_verdict WHERE revision_id = ?').run(args.revisionId)

  for (const taskKey of patch.dropTaskKeys) {
    dropAmendedNode(db, args.revisionId, taskKey)
  }
  const ordinalByTaskKey = new Map(
    amended.plan.map((task, ordinal) => [task.taskKey, ordinal] as const)
  )
  for (const [taskKey, ordinal] of ordinalByTaskKey) {
    db.prepare('UPDATE plan_node SET ordinal = ? WHERE revision_id = ? AND task_key = ?').run(
      ordinal,
      args.revisionId,
      taskKey
    )
  }
  for (const task of changedAmendmentTasks(currentPlan, patch)) {
    upsertAmendedNode(db, args, task, ordinalByTaskKey.get(task.taskKey)!)
  }

  if (args.replayOfAppliedPatch === undefined) {
    rejectOverruledPatches(db, args, touchedTaskKeys)
  }
  return recordAmendment(db, args, touchedTaskKeys)
}

/** A waiting repair was written for the old text of these tasks, and the owner has now decided it. */
function rejectOverruledPatches(
  db: Database.Database,
  { revisionId, amendedAtMs }: AmendRevisionArgs,
  taskKeys: readonly string[]
): void {
  db.prepare(
    `UPDATE plan_patch SET status = 'rejected', rejection = ?, resolved_at_ms = ?
     WHERE revision_id = ? AND status = 'pending' AND EXISTS (
       SELECT 1 FROM json_each(?) AS amended WHERE amended.value IN (
         SELECT json_extract(value, '$.taskKey') FROM json_each(payload_json, '$.repair.upsertTasks')
         UNION SELECT value FROM json_each(payload_json, '$.repair.dropTaskKeys')))`
  ).run(
    'changes-amended-task: the owner has changed a task of this repair since',
    amendedAtMs,
    revisionId,
    JSON.stringify(taskKeys)
  )
}

function recordAmendment(
  db: Database.Database,
  args: AmendRevisionArgs,
  touchedTaskKeys: readonly string[]
): RevisionAmendmentResult {
  const { patch } = args
  const ordinal = nextAmendmentOrdinal(db, args.revisionId)
  db.prepare(
    `INSERT INTO revision_amendment (
        id, watcher_id, revision_id, ordinal, digest, amended_at_ms, attestation, touched_task_keys_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    naturalId('objective_amendment', args.revisionId, patch.digest),
    args.watcherId,
    args.revisionId,
    ordinal,
    patch.digest,
    args.amendedAtMs,
    patch.attestation,
    JSON.stringify(touchedTaskKeys)
  )

  return { ok: true, revisionId: args.revisionId, digest: patch.digest, ordinal, replayed: false }
}

/**
 * Remaps requirements onto tasks the revision already has. The plan, its nodes and their reviews stay
 * exactly as they are, so a finished task can take on an obligation nobody had assigned to it.
 */
export function remapRevisionRequirementsInTransaction(
  db: Database.Database,
  args: AmendRevisionArgs
): RevisionAmendmentResult {
  const revision = oneRow<{ status: ObjectiveRevisionStatus; payload_json: string }>(
    db.prepare('SELECT status, payload_json FROM plan_revision WHERE id = ? AND watcher_id = ?'),
    args.revisionId,
    args.watcherId
  )
  if (revision?.status !== 'approved') {
    throw new Error('Requirements can only be remapped on an approved plan revision')
  }
  const replay = oneRow<{ ordinal: number }>(
    db.prepare('SELECT ordinal FROM revision_amendment WHERE revision_id = ? AND digest = ?'),
    args.revisionId,
    args.patch.digest
  )
  if (replay) {
    return {
      ok: true,
      revisionId: args.revisionId,
      digest: args.patch.digest,
      ordinal: replay.ordinal,
      replayed: true
    }
  }
  const { plan } = parseJson(PlannerReportSchema, revision.payload_json, 'plan payload')
  amendRequirementMappings(db, {
    watcherId: args.watcherId,
    revisionId: args.revisionId,
    previousPlan: plan,
    nextPlan: plan,
    declared: args.requirementMappings,
    keepCoverage: false
  })
  return recordAmendment(db, args, [])
}

function dropAmendedNode(db: Database.Database, revisionId: string, taskKey: string): void {
  db.prepare(
    `DELETE FROM check_attempt WHERE criterion_id IN
     (SELECT id FROM acceptance_criterion WHERE revision_id = ? AND task_key = ?)`
  ).run(revisionId, taskKey)
  db.prepare('DELETE FROM acceptance_criterion WHERE revision_id = ? AND task_key = ?').run(
    revisionId,
    taskKey
  )
  db.prepare('DELETE FROM plan_node WHERE revision_id = ? AND task_key = ?').run(
    revisionId,
    taskKey
  )
}

function upsertAmendedNode(
  db: Database.Database,
  args: AmendRevisionArgs,
  task: ObjectivePlanTask,
  planOrdinal: number
): void {
  // a shorter criteria list than before must drop the now-unnamed trailing ordinals and their checks
  db.prepare(
    `DELETE FROM check_attempt WHERE criterion_id IN
     (SELECT id FROM acceptance_criterion WHERE revision_id = ? AND task_key = ? AND ordinal >= ?)`
  ).run(args.revisionId, task.taskKey, task.criteria.length)
  db.prepare(
    'DELETE FROM acceptance_criterion WHERE revision_id = ? AND task_key = ? AND ordinal >= ?'
  ).run(args.revisionId, task.taskKey, task.criteria.length)

  db.prepare(
    `INSERT INTO plan_node (
      id, watcher_id, revision_id, task_key, title, spec, deps_json,
      orchestration_task_id, dispatch_id, dispatched_at_ms, amended_at_ms, ordinal
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)
    ON CONFLICT (revision_id, task_key) DO UPDATE SET
      title = excluded.title, spec = excluded.spec, deps_json = excluded.deps_json,
      orchestration_task_id = NULL, dispatch_id = NULL, dispatched_at_ms = NULL,
      amended_at_ms = excluded.amended_at_ms, ordinal = excluded.ordinal`
  ).run(
    naturalId('objective_node', args.revisionId, task.taskKey),
    args.watcherId,
    args.revisionId,
    task.taskKey,
    task.title,
    task.spec,
    JSON.stringify(task.deps),
    args.amendedAtMs,
    planOrdinal
  )

  task.criteria.forEach((criterion, ordinal) => {
    db.prepare(
      `DELETE FROM check_attempt WHERE criterion_id IN (
        SELECT id FROM acceptance_criterion
        WHERE revision_id = ? AND task_key = ? AND ordinal = ?
          AND NOT (body IS ? AND shell_checkable = ? AND check_command IS ?)
      )`
    ).run(
      args.revisionId,
      task.taskKey,
      ordinal,
      criterion.body,
      criterion.shellCheckable ? 1 : 0,
      criterion.checkCommand
    )
    db.prepare(
      `INSERT INTO acceptance_criterion (
        id, watcher_id, revision_id, task_key, ordinal, body, shell_checkable, check_command
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (revision_id, task_key, ordinal) DO UPDATE SET
        body = excluded.body, shell_checkable = excluded.shell_checkable, check_command = excluded.check_command`
    ).run(
      naturalId('objective_criterion', args.revisionId, task.taskKey, ordinal),
      args.watcherId,
      args.revisionId,
      task.taskKey,
      ordinal,
      criterion.body,
      criterion.shellCheckable ? 1 : 0,
      criterion.checkCommand
    )
  })
}

function nextAmendmentOrdinal(db: Database.Database, revisionId: string): number {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: node:sqlite returns an untyped row; COALESCE(MAX(ordinal), -1) + 1 always yields a numeric value.
  const row = db
    .prepare(
      'SELECT COALESCE(MAX(ordinal), -1) + 1 AS value FROM revision_amendment WHERE revision_id = ?'
    )
    .get(revisionId) as { value: number }
  return row.value
}
