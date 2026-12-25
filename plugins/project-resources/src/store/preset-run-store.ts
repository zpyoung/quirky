import { z } from 'zod'
import { runReasonSchema, runStatusSchema, UNFINISHED } from '../preset-outcome'
import { OWNING_HOST } from '../resource-entry'
import { presetDefinitionSchema } from '../workspace-preset'
import type { StoreScope } from './resources-db'

const KEPT_RUNS = 10

const runSchema = z.object({
  id: z.string(),
  presetId: z.string(),
  presetRevision: z.number(),
  /** Exactly what was reviewed, whatever the preset says now. */
  definition: z
    .string()
    .transform((text): unknown => JSON.parse(text))
    .pipe(presetDefinitionSchema),
  /** Desktop callers only, because a worktree key holds its absolute path. */
  workspaceKey: z.string(),
  workspaceName: z.string(),
  digest: z.string(),
  /** How often the project had been taken back from this plugin. More since then ends the run. */
  withdrawals: z.number(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type PresetRun = z.infer<typeof runSchema>

const stepSchema = z.object({
  stepId: z.string(),
  status: runStatusSchema,
  reason: runReasonSchema.nullable(),
  /** Where its resource pointed when it was reviewed. */
  bindingRevision: z.number().nullable(),
  updatedAt: z.number()
})
export type RunStep = z.infer<typeof stepSchema>

const RUN_COLUMNS = `id, preset_id AS presetId, preset_revision AS presetRevision, definition,
  workspace_key AS workspaceKey, workspace_name AS workspaceName, digest, withdrawals,
  created_at AS createdAt, updated_at AS updatedAt`

/** Each time someone opened a preset, and what became of every step. */
export class PresetRunStore {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  private get at(): [string, string] {
    return [OWNING_HOST, this.scope.projectKey]
  }

  find(id: string): PresetRun | null {
    const row = this.scope.db
      .prepare(
        `SELECT ${RUN_COLUMNS} FROM preset_runs WHERE host_id = ? AND project_key = ? AND id = ?`
      )
      .get(...this.at, id)
    return row ? runSchema.parse({ ...row }) : null
  }

  /** In the order of the preset. */
  stepsOf(runId: string): RunStep[] {
    return this.scope.db
      .prepare(
        `SELECT step_id AS stepId, status, reason, binding_revision AS bindingRevision,
           updated_at AS updatedAt FROM preset_run_steps
         WHERE host_id = ? AND project_key = ? AND run_id = ? ORDER BY position`
      )
      .all(...this.at, runId)
      .map((row) => stepSchema.parse({ ...row }))
  }

  /** The last run of each preset in each workspace, where it didn't get to the end. */
  unfinished(): PresetRun[] {
    return this.scope.db
      .prepare(
        `SELECT ${RUN_COLUMNS} FROM preset_runs AS run
         WHERE host_id = ? AND project_key = ?
           AND EXISTS (SELECT 1 FROM preset_run_steps AS step
             WHERE step.host_id = run.host_id AND step.project_key = run.project_key
               AND step.run_id = run.id
               AND step.status IN (${UNFINISHED.map(() => '?').join(', ')}))
           AND NOT EXISTS (SELECT 1 FROM preset_runs AS later
             WHERE later.host_id = run.host_id AND later.project_key = run.project_key
               AND later.preset_id = run.preset_id AND later.workspace_key = run.workspace_key
               AND (later.created_at, later.rowid) > (run.created_at, run.rowid))
         ORDER BY created_at DESC, rowid DESC`
      )
      .all(...this.at, ...UNFINISHED)
      .map((row) => runSchema.parse({ ...row }))
  }

  /** Forgets the oldest ones. What they opened is known from the slots. */
  create(
    run: Omit<PresetRun, 'createdAt' | 'updatedAt'>,
    steps: Omit<RunStep, 'updatedAt'>[]
  ): void {
    const { db, now } = this.scope
    const at = now()
    db.prepare(
      `INSERT INTO preset_runs(host_id, project_key, id, preset_id, preset_revision, definition,
         workspace_key, workspace_name, digest, withdrawals, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      ...this.at,
      run.id,
      run.presetId,
      run.presetRevision,
      JSON.stringify(run.definition),
      run.workspaceKey,
      run.workspaceName,
      run.digest,
      run.withdrawals,
      at,
      at
    )
    const insert = db.prepare(
      `INSERT INTO preset_run_steps(host_id, project_key, run_id, step_id, position, status, reason,
         binding_revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    steps.forEach(({ stepId, status, reason, bindingRevision }, position) =>
      insert.run(...this.at, run.id, stepId, position, status, reason, bindingRevision, at)
    )
    const place = [...this.at, run.presetId, run.workspaceKey]
    db.prepare(
      `DELETE FROM preset_runs
       WHERE host_id = ?1 AND project_key = ?2 AND preset_id = ?3 AND workspace_key = ?4
         AND rowid NOT IN (SELECT rowid FROM preset_runs
           WHERE host_id = ?1 AND project_key = ?2 AND preset_id = ?3 AND workspace_key = ?4
           ORDER BY created_at DESC, rowid DESC LIMIT ?5)`
    ).run(...place, KEPT_RUNS)
  }

  /** False when it is no longer as the caller read it, and then nothing changed. */
  changeStep(
    runId: string,
    { stepId, status }: Pick<RunStep, 'stepId' | 'status'>,
    next: Pick<RunStep, 'status' | 'reason'>
  ): boolean {
    const { db, now } = this.scope
    const at = now()
    const { changes } = db
      .prepare(
        `UPDATE preset_run_steps SET status = ?, reason = ?, updated_at = ?
         WHERE host_id = ? AND project_key = ? AND run_id = ? AND step_id = ? AND status = ?`
      )
      .run(next.status, next.reason, at, ...this.at, runId, stepId, status)
    if (Number(changes) === 0) {
      return false
    }
    db.prepare(
      'UPDATE preset_runs SET updated_at = ? WHERE host_id = ? AND project_key = ? AND id = ?'
    ).run(at, ...this.at, runId)
    return true
  }
}
