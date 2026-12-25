import { z } from 'zod'
import { UnmetItemSchema } from '../../shared/fork-loops/adaptive-observation'
import {
  CheckpointCostSchema,
  CheckpointMeasuresSchema,
  CheckpointMetricsSchema,
  CheckpointStandingSchema,
  LoopAttemptSchema,
  LoopExternalEffectSchema,
  LoopRestoreRecordSchema,
  type LoopAttempt,
  type LoopExternalEffect
} from '../../shared/fork-loops/loop-checkpoint'
import type Database from '../sqlite/sync-database'
import { patchAssignments, type LoopDatabase } from './loop-database'
import { nullableJson } from './loop-json-columns'
import { writeLoopRecords } from './loop-database-write'
import { OutputManifestSchema } from './loop-output-files'
import { supersedePendingDecision } from './loop-owner-decision-store'

/** Checkpoints whose files are kept besides the baseline, the best and the latest. */
export const RECENT_CHECKPOINTS_KEPT = 20
/** Rows kept per loop once their files are gone, so a comparison still shows what was tried. */
export const CHECKPOINT_ROWS_KEPT = 200
export const RESTORES_KEPT = 50
/** Going back past the oldest step kept needs a person, because who changed what is forgotten. */
export const WORKSPACE_STEPS_KEPT = 500

const HeldTreeSchema = z
  .object({ id: z.string(), ref: z.string(), gitCommonDir: z.string() })
  .strict()
export type HeldTree = z.infer<typeof HeldTreeSchema>

/** Hashes of the workspace at one moment; a null part could not be read. */
export const WorkspaceStateSchema = z
  .object({ tree: z.string().nullable(), outputs: OutputManifestSchema.nullable() })
  .strict()
export type WorkspaceState = z.infer<typeof WorkspaceStateSchema>

const StoredCheckpointSchema = z.object({
  seq: z.number(),
  at: z.number(),
  epoch: z.number(),
  objectiveRevision: z.number(),
  scope: z.string(),
  iteration: LoopAttemptSchema.nullable(),
  input: z.string().nullable(),
  /** The last step and external effect filed before it. */
  afterStep: z.number(),
  afterEffect: z.number(),
  parentSeq: z.number().nullable(),
  restoredFrom: z.number().nullable(),
  tree: HeldTreeSchema.nullable(),
  outputs: OutputManifestSchema.nullable(),
  metrics: CheckpointMetricsSchema.nullable(),
  /** Null for a goal without trade-offs, and for a row an older build filed. */
  measures: CheckpointMeasuresSchema.nullable(),
  standing: CheckpointStandingSchema,
  leads: z.boolean(),
  eligible: z.boolean(),
  ineligibleReason: z.string().nullable(),
  withdrawnReason: z.string().nullable(),
  evidence: z.array(z.number()),
  unmet: z.array(UnmetItemSchema),
  cost: CheckpointCostSchema,
  /** Why its files could not be saved, or not all of them. */
  unsavedReason: z.string().nullable(),
  /** When retention let its files go. */
  releasedAt: z.number().nullable()
})
export type StoredCheckpoint = z.infer<typeof StoredCheckpointSchema>
export type NewCheckpoint = Omit<
  StoredCheckpoint,
  'seq' | 'at' | 'afterStep' | 'afterEffect' | 'withdrawnReason' | 'releasedAt'
>

/** One stretch of work the loop answers for: an iteration, or a restore. */
export const WorkspaceStepSchema = z.object({
  before: WorkspaceStateSchema,
  /** Null while it runs, and for good when the app stopped before it ended. */
  after: WorkspaceStateSchema.nullable(),
  /** Anyone else who was working in the workspace meanwhile. */
  others: z.array(z.string()),
  /** Files saved from an editor meanwhile. */
  saved: z.array(z.string()),
  /** The only files it wrote, when that is known; null for an agent's work. */
  only: z.array(z.string()).nullable()
})
export type WorkspaceStep = z.infer<typeof WorkspaceStepSchema>

const RestoreChangeSchema = z
  .object({
    path: z.string(),
    before: z.object({ sha256: z.string(), mode: z.number() }).strict().nullable(),
    after: z.object({ sha256: z.string(), mode: z.number() }).strict().nullable()
  })
  .strict()
export type RestoreChange = z.infer<typeof RestoreChangeSchema>

const StoredRestoreSchema = LoopRestoreRecordSchema.omit({ files: true }).extend({
  iteration: LoopAttemptSchema.nullable(),
  changes: z.array(RestoreChangeSchema)
})
export type StoredRestore = z.infer<typeof StoredRestoreSchema>
export type NewRestore = Pick<
  StoredRestore,
  'checkpoint' | 'trigger' | 'iteration' | 'changes' | 'reason' | 'diff'
> & { state: 'applying' | 'conflict' }

const RowSchema = z.record(z.string(), z.unknown())
const LastSchema = z.object({ last: z.number().nullable() })

const parsed = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : null)

function toCheckpoint(raw: unknown): StoredCheckpoint {
  const row = RowSchema.parse(raw)
  return StoredCheckpointSchema.parse({
    ...row,
    objectiveRevision: row.objective_revision,
    iteration: parsed(row.iteration_json),
    afterStep: row.after_step,
    afterEffect: row.after_effect,
    parentSeq: row.parent_seq,
    restoredFrom: row.restored_from,
    tree: parsed(row.tree_json),
    outputs: parsed(row.outputs_json),
    metrics: parsed(row.metrics_json),
    measures: parsed(row.measures_json),
    leads: row.leads === 1,
    eligible: row.eligible === 1,
    ineligibleReason: row.ineligible_reason,
    withdrawnReason: row.withdrawn_reason,
    evidence: parsed(row.evidence_json),
    unmet: parsed(row.unmet_json),
    cost: parsed(row.cost_json),
    unsavedReason: row.unsaved_reason,
    releasedAt: row.released_at
  })
}

function toRestore(raw: unknown): StoredRestore {
  const row = RowSchema.parse(raw)
  return StoredRestoreSchema.parse({
    seq: row.seq,
    checkpoint: row.checkpoint_seq,
    trigger: row.source,
    state: row.state,
    at: row.at,
    reason: row.reason,
    diff: row.diff,
    differs: parsed(row.differs_json),
    iteration: parsed(row.iteration_json),
    changes: parsed(row.changes_json)
  })
}

type Table = 'checkpoints' | 'workspace_steps' | 'restores' | 'external_effects'

function nextSeq(db: Database.Database, table: Table, loopId: string): number {
  const row = db.prepare(`SELECT MAX(seq) AS last FROM ${table} WHERE loop_id = ?`).get(loopId)
  return (LastSchema.parse(row).last ?? 0) + 1
}

function insert(
  db: Database.Database,
  table: Table,
  columns: Record<string, Database.BindValue>
): void {
  const names = Object.keys(columns)
  db.prepare(
    `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
  ).run(...Object.values(columns))
}

/** What a loop can go back to: its checkpoints, who changed what since, and every restore. */
export class LoopCheckpointStore {
  constructor(
    private readonly database: LoopDatabase,
    private readonly now: () => number = Date.now
  ) {}

  add(loopId: string, checkpoint: NewCheckpoint): StoredCheckpoint {
    return writeLoopRecords(this.database, (db) => {
      const seq = nextSeq(db, 'checkpoints', loopId)
      const at = this.now()
      const afterStep = nextSeq(db, 'workspace_steps', loopId) - 1
      const afterEffect = nextSeq(db, 'external_effects', loopId) - 1
      insert(db, 'checkpoints', {
        loop_id: loopId,
        seq,
        at,
        epoch: checkpoint.epoch,
        objective_revision: checkpoint.objectiveRevision,
        scope: checkpoint.scope,
        iteration_json: JSON.stringify(checkpoint.iteration),
        input: checkpoint.input,
        after_step: afterStep,
        after_effect: afterEffect,
        parent_seq: checkpoint.parentSeq,
        restored_from: checkpoint.restoredFrom,
        tree_json: nullableJson(checkpoint.tree),
        outputs_json: nullableJson(checkpoint.outputs),
        unsaved_reason: checkpoint.unsavedReason,
        ...this.judgementColumns(checkpoint)
      })
      return {
        ...checkpoint,
        seq,
        at,
        afterStep,
        afterEffect,
        withdrawnReason: null,
        releasedAt: null
      }
    })
  }

  /** Files a new judgement of the same workspace state, once more of it was measured. */
  rejudge(loopId: string, seq: number, checkpoint: NewCheckpoint): void {
    const columns = Object.entries(this.judgementColumns(checkpoint))
    writeLoopRecords(this.database, (db) => {
      db.prepare(
        `UPDATE checkpoints SET ${columns.map(([name]) => `${name} = ?`).join(', ')}
         WHERE loop_id = ? AND seq = ?`
      ).run(...columns.map(([, value]) => value), loopId, seq)
    })
  }

  withdraw(loopId: string, seq: number, reason: string): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare('UPDATE checkpoints SET withdrawn_reason = ? WHERE loop_id = ? AND seq = ?').run(
        reason,
        loopId,
        seq
      )
    })
  }

  /** Oldest first. */
  list(loopId: string): StoredCheckpoint[] {
    return this.database
      .connection()
      .prepare('SELECT * FROM checkpoints WHERE loop_id = ? ORDER BY seq ASC')
      .all(loopId)
      .map(toCheckpoint)
  }

  get(loopId: string, seq: number): StoredCheckpoint | null {
    const row = this.database
      .connection()
      .prepare('SELECT * FROM checkpoints WHERE loop_id = ? AND seq = ?')
      .get(loopId, seq)
    return row ? toCheckpoint(row) : null
  }

  /** Marks files as let go before anything deletes them, and drops rows past the limit. */
  release(loopId: string, keep: ReadonlySet<number>): void {
    writeLoopRecords(this.database, (db) => {
      const checkpoints = db
        .prepare('SELECT * FROM checkpoints WHERE loop_id = ? ORDER BY seq ASC')
        .all(loopId)
        .map(toCheckpoint)
      const release = db.prepare(
        'UPDATE checkpoints SET released_at = ? WHERE loop_id = ? AND seq = ? AND released_at IS NULL'
      )
      const drop = db.prepare('DELETE FROM checkpoints WHERE loop_id = ? AND seq = ?')
      checkpoints.forEach(({ seq }, index) => {
        if (keep.has(seq)) {
          return
        }
        release.run(this.now(), loopId, seq)
        if (index < checkpoints.length - CHECKPOINT_ROWS_KEPT) {
          drop.run(loopId, seq)
        }
      })
      const oldest = checkpoints.find(({ seq }) => keep.has(seq))
      const newest = nextSeq(db, 'workspace_steps', loopId) - 1
      // the newest step stays, because the next one is numbered after it
      db.prepare('DELETE FROM workspace_steps WHERE loop_id = ? AND seq <= ? AND seq < ?').run(
        loopId,
        Math.max(oldest?.afterStep ?? newest, newest - WORKSPACE_STEPS_KEPT),
        newest
      )
    })
  }

  /** Files an iteration's step before the agent is sent anything. */
  openStep(loopId: string, before: WorkspaceState): number {
    return writeLoopRecords(this.database, (db) =>
      this.insertStep(db, loopId, { before, after: null, others: [], saved: [], only: null })
    )
  }

  closeStep(
    loopId: string,
    seq: number,
    end: Pick<WorkspaceStep, 'after' | 'others' | 'saved'>
  ): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare(
        `UPDATE workspace_steps SET after_json = ?, others_json = ?, saved_json = ?
         WHERE loop_id = ? AND seq = ?`
      ).run(
        nullableJson(end.after),
        JSON.stringify(end.others),
        JSON.stringify(end.saved),
        loopId,
        seq
      )
    })
  }

  /** Drops a step whose prompt was never sent. */
  dropStep(loopId: string, seq: number): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare('DELETE FROM workspace_steps WHERE loop_id = ? AND seq = ?').run(loopId, seq)
    })
  }

  /** Oldest first, everything filed after step `after`. */
  listSteps(loopId: string, after: number): WorkspaceStep[] {
    return this.database
      .connection()
      .prepare('SELECT * FROM workspace_steps WHERE loop_id = ? AND seq > ? ORDER BY seq ASC')
      .all(loopId, after)
      .map((raw) => {
        const row = RowSchema.parse(raw)
        return WorkspaceStepSchema.parse({
          before: parsed(row.before_json),
          after: parsed(row.after_json),
          others: parsed(row.others_json),
          saved: parsed(row.saved_json),
          only: parsed(row.only_json)
        })
      })
  }

  /** Whether step `seq` was let go, so what follows it is not the whole history. */
  isStepGone(loopId: string, seq: number): boolean {
    return (
      this.database
        .connection()
        .prepare('SELECT 1 FROM workspace_steps WHERE loop_id = ? AND seq = ?')
        .get(loopId, seq) === undefined
    )
  }

  /** Files what a restore is about to do, or why it will not. */
  addRestore(loopId: string, restore: NewRestore): StoredRestore {
    return writeLoopRecords(this.database, (db) => {
      const seq = nextSeq(db, 'restores', loopId)
      const at = this.now()
      insert(db, 'restores', {
        loop_id: loopId,
        seq,
        checkpoint_seq: restore.checkpoint,
        source: restore.trigger,
        state: restore.state,
        at,
        iteration_json: JSON.stringify(restore.iteration),
        changes_json: JSON.stringify(restore.changes),
        reason: restore.reason,
        differs_json: '[]',
        diff: restore.diff
      })
      db.prepare("DELETE FROM restores WHERE loop_id = ? AND seq <= ? AND state <> 'applying'").run(
        loopId,
        seq - RESTORES_KEPT
      )
      return { ...restore, seq, at, differs: [] }
    })
  }

  /**
   * Everything a finished restore changes about the loop, in one step: its files are the loop's own
   * work, measurements under the old epoch are stale, and the allowance starts again.
   */
  finishRestore(loopId: string, seq: number, step: WorkspaceStep, exploredThrough: number): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare(
        "UPDATE restores SET state = 'applied', ended_at = ? WHERE loop_id = ? AND seq = ?"
      ).run(this.now(), loopId, seq)
      db.prepare(
        `UPDATE loops SET restore_epoch = restore_epoch + 1, explored_through = ?,
           action_revision = action_revision + 1 WHERE id = ?`
      ).run(exploredThrough, loopId)
      // the question is answered, and resuming no longer keeps the worse result
      const settled = patchAssignments({ pauseReason: 'ask-before-next', pauseDetail: null })
      db.prepare(
        `UPDATE loops SET ${settled.map(([column]) => `${column} = ?`).join(', ')}, updated_at = ?
         WHERE id = ? AND state = 'paused' AND checkpoint_pause_reason = 'checkpoint-recovery'`
      ).run(...settled.map(([, value]) => value), this.now(), loopId)
      // a proposal was about the files as they were
      supersedePendingDecision(db, loopId, this.now())
      this.insertStep(db, loopId, step)
    })
  }

  rollBackRestore(loopId: string, seq: number, reason: string, differs: readonly string[]): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare(
        `UPDATE restores SET state = 'rolled-back', ended_at = ?, reason = ?, differs_json = ?
         WHERE loop_id = ? AND seq = ?`
      ).run(this.now(), reason, JSON.stringify(differs), loopId, seq)
    })
  }

  /** Oldest first. */
  listRestores(loopId: string): StoredRestore[] {
    return this.database
      .connection()
      .prepare('SELECT * FROM restores WHERE loop_id = ? ORDER BY seq ASC')
      .all(loopId)
      .map(toRestore)
  }

  addEffect(
    loopId: string,
    effect: Pick<LoopExternalEffect, 'kind' | 'description'> & { iteration: LoopAttempt | null }
  ): LoopExternalEffect {
    return writeLoopRecords(this.database, (db) => {
      const seq = nextSeq(db, 'external_effects', loopId)
      const at = this.now()
      insert(db, 'external_effects', {
        loop_id: loopId,
        seq,
        at,
        iteration_json: JSON.stringify(effect.iteration),
        kind: effect.kind,
        description: effect.description
      })
      return { ...effect, seq, at }
    })
  }

  listEffects(loopId: string, after = 0): LoopExternalEffect[] {
    return this.database
      .connection()
      .prepare('SELECT * FROM external_effects WHERE loop_id = ? AND seq > ? ORDER BY seq ASC')
      .all(loopId, after)
      .map((raw) => {
        const row = RowSchema.parse(raw)
        return LoopExternalEffectSchema.parse({
          seq: row.seq,
          at: row.at,
          kind: row.kind,
          description: row.description,
          iteration: parsed(row.iteration_json)
        })
      })
  }

  private insertStep(db: Database.Database, loopId: string, step: WorkspaceStep): number {
    const seq = nextSeq(db, 'workspace_steps', loopId)
    insert(db, 'workspace_steps', {
      loop_id: loopId,
      seq,
      before_json: JSON.stringify(step.before),
      after_json: nullableJson(step.after),
      others_json: JSON.stringify(step.others),
      saved_json: JSON.stringify(step.saved),
      only_json: nullableJson(step.only)
    })
    return seq
  }

  private judgementColumns(checkpoint: NewCheckpoint): Record<string, Database.BindValue> {
    return {
      metrics_json: nullableJson(checkpoint.metrics),
      measures_json: nullableJson(checkpoint.measures),
      standing: checkpoint.standing,
      leads: checkpoint.leads ? 1 : 0,
      eligible: checkpoint.eligible ? 1 : 0,
      ineligible_reason: checkpoint.ineligibleReason,
      evidence_json: JSON.stringify(checkpoint.evidence),
      unmet_json: JSON.stringify(checkpoint.unmet),
      cost_json: JSON.stringify(checkpoint.cost)
    }
  }
}
