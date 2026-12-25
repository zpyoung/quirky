import { z } from 'zod'
import {
  AdaptiveLoopConfigSchema,
  ObjectiveRevisionSchema,
  type ObjectiveRevision
} from '../../shared/fork-loops/adaptive-objective'
import { LoopCheckpointPolicySchema } from '../../shared/fork-loops/loop-checkpoint-policy'
import { LoopHandoffConfigSchema } from '../../shared/fork-loops/loop-handoff'
import { LoopRefereeConfigSchema } from '../../shared/fork-loops/loop-referee'
import {
  CheckOutcomeSchema,
  DiffStatsSchema,
  EvaluatorVerdictSchema,
  IterationEndReasonSchema,
  LoopConfigSchema,
  LoopLaunchOverridesSchema,
  LoopPresetSchema,
  LoopStateSchema,
  ParsedMarkerSchema,
  PauseReasonSchema,
  type CheckOutcome,
  type DiffStats,
  type EvaluatorVerdict,
  type IterationEndReason,
  type LoopConfig,
  type LoopErrorCode,
  type LoopPreset,
  type LoopState,
  type ParsedMarker,
  type PauseReason
} from '../../shared/fork-loops/loop-types'
import { isTuiAgent } from '../../shared/tui-agent-config'
import type { TuiAgent } from '../../shared/tui-agent'
import type Database from '../sqlite/sync-database'
import {
  ScopedSqliteDatabase,
  type ScopedDatabaseDirectorySource
} from '../fork-heimdall/scoped-sqlite-database'
import {
  ADAPTIVE_READ_COLUMNS,
  ADAPTIVE_ROW_SHAPE,
  adaptiveAssignments,
  adaptiveFieldsOf,
  withStoredBudget,
  type LoopAdaptiveFields
} from './loop-adaptive-columns'
import { LOOP_ADAPTIVE_SCHEMA_SQL } from './loop-adaptive-schema'
import {
  CHECKPOINT_READ_COLUMNS,
  encodeCheckpointPauseReason,
  LOOP_SCHEMA_V3_SQL
} from './loop-checkpoint-schema'
import { LOOP_SCHEMA_V1_SQL } from './loop-base-schema'
import { encodeHandoffPauseReason, LOOP_HANDOFF_SCHEMA_SQL } from './loop-handoff-schema'
import { LOOP_REFEREE_SCHEMA_SQL } from './loop-referee-schema'
import {
  encodeAdaptivePauseReason,
  encodePauseReason,
  LOOP_SCHEMA_V2_SQL,
  OBJECTIVE_READ_COLUMNS
} from './loop-objective-schema'
import { LOOP_RESULT_COMPARISON_SCHEMA_SQL } from './loop-result-comparison-schema'

/** One step per version, in order; an entry's place is its version. */
const LOOP_MIGRATIONS = [
  LOOP_SCHEMA_V1_SQL,
  LOOP_SCHEMA_V2_SQL,
  LOOP_SCHEMA_V3_SQL,
  LOOP_ADAPTIVE_SCHEMA_SQL,
  LOOP_RESULT_COMPARISON_SCHEMA_SQL,
  LOOP_HANDOFF_SCHEMA_SQL,
  LOOP_REFEREE_SCHEMA_SQL
]
export const LOOP_DATABASE_SCHEMA_VERSION = LOOP_MIGRATIONS.length
export const LOOP_DATABASE_BUSY_TIMEOUT_MS = 5_000

/** Lazily owns the profile-scoped loop persistence database. */
export class LoopDatabase {
  private readonly scoped: ScopedSqliteDatabase

  constructor(profileDirectory: ScopedDatabaseDirectorySource) {
    this.scoped = new ScopedSqliteDatabase({
      profileDirectory,
      supportsInMemory: true,
      subdirectory: 'fork-loops',
      filename: 'loops.db',
      schemaVersion: LOOP_DATABASE_SCHEMA_VERSION,
      migrations: LOOP_MIGRATIONS,
      busyTimeoutMs: LOOP_DATABASE_BUSY_TIMEOUT_MS,
      missingDirectoryMessage: 'Loop persistence requires a profile storage directory',
      readOnlyMessage: 'Loop database schema is newer than this build; database is read-only'
    })
  }

  connection(): Database.Database {
    return this.scoped.connection()
  }

  isReadOnly(): boolean {
    return this.scoped.isReadOnly()
  }

  databasePath(): string {
    return this.scoped.databasePath()
  }

  assertWritable(): void {
    this.scoped.assertWritable()
  }

  close(): void {
    this.scoped.close()
  }
}

export const ITERATION_OUTPUT_TAIL_LIMIT = 16 * 1024
export const CHECK_OUTPUT_TAIL_LIMIT = 4_000
export const ENDED_LOOP_ITERATIONS_KEPT = 200

export type LoopLaunchOverrides = z.infer<typeof LoopLaunchOverridesSchema>
export type LoopWorkspaceKind = 'git' | 'folder'
export type QueueItemState = 'pending' | 'in-flight' | 'done'

export type StoredLoop = LoopAdaptiveFields & {
  id: string
  worktreeId: string
  workspaceKind: LoopWorkspaceKind
  executionHostId: string
  name: string
  slug: string
  agent: TuiAgent
  launchOverrides: LoopLaunchOverrides | null
  preset: LoopPreset
  config: LoopConfig
  state: LoopState
  pauseReason: PauseReason | null
  pauseDetail: string | null
  tabId: string | null
  paneKey: string | null
  ptyId: string | null
  detached: boolean
  iterationsCompleted: number
  activeMs: number
  costUsd: number | null
  skippedTicks: number
  nextIterationAt: number | null
  createdAt: number
  updatedAt: number
  endedAt: number | null
  /** The host's numbering of `config.adaptive`; null on a Standard loop. */
  objective: ObjectiveRevision | null
  /** The last iteration whose protected-path hits a person resumed past. */
  reviewedHitsThrough: number
  /** Restores applied to this loop's files; anything measured under a lower number is stale. */
  restoreEpoch: number
  /** The last iteration a person kept, or a restore already dealt with, however it compared. */
  exploredThrough: number
}

export type LoopInsert = Pick<
  StoredLoop,
  | 'id'
  | 'worktreeId'
  | 'workspaceKind'
  | 'executionHostId'
  | 'name'
  | 'slug'
  | 'agent'
  | 'preset'
  | 'config'
  | 'state'
> &
  Partial<
    Omit<
      StoredLoop,
      | 'createdAt'
      | 'updatedAt'
      | 'endedAt'
      | 'objective'
      | 'reviewedHitsThrough'
      | 'restoreEpoch'
      | 'exploredThrough'
    >
  >

export type LoopPatch = Partial<
  Omit<StoredLoop, 'id' | 'createdAt' | 'updatedAt' | 'objective' | 'restoreEpoch'>
>

export type StoredIteration = {
  loopId: string
  n: number
  attempt: number
  promptSent: string
  startedAt: number
  endedAt: number | null
  endReason: IterationEndReason | null
  check: CheckOutcome | null
  evaluator: EvaluatorVerdict | null
  diff: DiffStats | null
  costUsd: number | null
  markers: ParsedMarker[]
  outputTail: string | null
  treeBefore: string | null
  treeAfter: string | null
  protectedPathHits: string[]
  checkpointCommit: string | null
  error: string | null
  queueClaim: string | null
}

export type IterationInsert = Pick<StoredIteration, 'n' | 'attempt' | 'promptSent' | 'startedAt'> &
  Partial<Omit<StoredIteration, 'loopId' | 'n' | 'attempt' | 'promptSent' | 'startedAt'>>

export type IterationPatch = Partial<
  Omit<StoredIteration, 'loopId' | 'n' | 'attempt' | 'startedAt' | 'queueClaim'>
>

export type QueueItem = {
  loopId: string
  id: string
  position: number
  body: string
  state: QueueItemState
  claim: number
}

export type SteerNote = {
  loopId: string
  id: string
  body: string
  createdAt: number
  consumedByIteration: number | null
}

/** Store failure carrying a wire-stable `LoopErrorCode`. */
export class LoopStoreError extends Error {
  readonly code: LoopErrorCode

  constructor(code: LoopErrorCode, message: string) {
    super(message)
    this.name = 'LoopStoreError'
    this.code = code
  }
}

const LoopRowSchema = z.object({
  ...ADAPTIVE_ROW_SHAPE,
  id: z.string(),
  worktree_id: z.string(),
  workspace_kind: z.enum(['git', 'folder']),
  execution_host_id: z.string(),
  name: z.string(),
  slug: z.string(),
  agent: z.string(),
  launch_overrides_json: z.string().nullable(),
  preset: LoopPresetSchema,
  config_json: z.string(),
  state: LoopStateSchema,
  pause_reason: PauseReasonSchema.nullable(),
  adaptive_pause_reason: PauseReasonSchema.nullable(),
  checkpoint_pause_reason: PauseReasonSchema.nullable(),
  handoff_pause_reason: PauseReasonSchema.nullable(),
  pause_detail: z.string().nullable(),
  tab_id: z.string().nullable(),
  pane_key: z.string().nullable(),
  pty_id: z.string().nullable(),
  detached: z.number(),
  iterations_completed: z.number(),
  active_ms: z.number(),
  cost_usd: z.number().nullable(),
  skipped_ticks: z.number(),
  next_iteration_at: z.number().nullable(),
  created_at: z.number(),
  updated_at: z.number(),
  ended_at: z.number().nullable(),
  objective_revision: z.number().nullable(),
  reviewed_hits_through: z.number(),
  adaptive_json: z.string().nullable(),
  since_json: z.string().nullable(),
  checkpoints_json: z.string().nullable(),
  handoff_json: z.string().nullable(),
  referee_json: z.string().nullable(),
  restore_epoch: z.number(),
  explored_through: z.number()
})

const IterationRowSchema = z.object({
  loop_id: z.string(),
  n: z.number(),
  attempt: z.number(),
  prompt_sent: z.string(),
  started_at: z.number(),
  ended_at: z.number().nullable(),
  end_reason: IterationEndReasonSchema.nullable(),
  check_json: z.string().nullable(),
  evaluator_json: z.string().nullable(),
  diff_json: z.string().nullable(),
  cost_usd: z.number().nullable(),
  markers_json: z.string().nullable(),
  output_tail: z.string().nullable(),
  tree_before: z.string().nullable(),
  tree_after: z.string().nullable(),
  protected_path_hits_json: z.string().nullable(),
  checkpoint_commit: z.string().nullable(),
  error: z.string().nullable(),
  queue_claim: z.string().nullable()
})

const QueueRowSchema = z.object({
  loop_id: z.string(),
  id: z.string(),
  position: z.number(),
  body: z.string(),
  state: z.enum(['pending', 'in-flight', 'done']),
  claim: z.number()
})

const SteerNoteRowSchema = z.object({
  loop_id: z.string(),
  id: z.string(),
  body: z.string(),
  created_at: z.number(),
  consumed_by_iteration: z.number().nullable()
})

export const LOOP_COLUMNS = `id, worktree_id, workspace_kind, execution_host_id, name, slug, agent,
  launch_overrides_json, preset, config_json, state, pause_reason, pause_detail, tab_id, pane_key,
  pty_id, detached, iterations_completed, active_ms, cost_usd, skipped_ticks, next_iteration_at,
  created_at, updated_at, ended_at, adaptive_pause_reason, checkpoint_pause_reason, checkpoints_json,
  handoff_pause_reason, handoff_json, referee_json`
export const LOOP_READ_COLUMNS = `${LOOP_COLUMNS}, ${CHECKPOINT_READ_COLUMNS}, ${OBJECTIVE_READ_COLUMNS}, ${ADAPTIVE_READ_COLUMNS}`

export const ITERATION_COLUMNS = `loop_id, n, attempt, prompt_sent, started_at, ended_at, end_reason,
  check_json, evaluator_json, diff_json, cost_usd, markers_json, output_tail, tree_before, tree_after,
  protected_path_hits_json, checkpoint_commit, error, queue_claim`

export const QUEUE_COLUMNS = 'loop_id, id, position, body, state, claim'
export const STEER_NOTE_COLUMNS = 'loop_id, id, body, created_at, consumed_by_iteration'

export function nullableJson(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value)
}

export function pick<T>(next: T | undefined, current: T): T {
  return next === undefined ? current : next
}

export function assign<V>(
  out: [string, Database.BindValue][],
  column: string,
  value: V | undefined,
  encode: (value: V) => Database.BindValue
): void {
  if (value !== undefined) {
    out.push([column, encode(value)])
  }
}

export function identity<V extends Database.BindValue>(value: V): V {
  return value
}

/** The config without the parts older builds cannot parse, which have columns of their own. */
export function encodeConfig({
  adaptive: _adaptive,
  checkpoints: _checkpoints,
  budget: _budget,
  handoff: _handoff,
  referee: _referee,
  ...config
}: LoopConfig): string {
  return JSON.stringify(config)
}

export function patchAssignments(patch: LoopPatch): [string, Database.BindValue][] {
  const out = adaptiveAssignments(patch)
  assign(out, 'worktree_id', patch.worktreeId, identity)
  assign(out, 'workspace_kind', patch.workspaceKind, identity)
  assign(out, 'execution_host_id', patch.executionHostId, identity)
  assign(out, 'name', patch.name, identity)
  assign(out, 'slug', patch.slug, identity)
  assign(out, 'agent', patch.agent, identity)
  assign(out, 'launch_overrides_json', patch.launchOverrides, nullableJson)
  assign(out, 'preset', patch.preset, identity)
  assign(out, 'config_json', patch.config, encodeConfig)
  assign(out, 'checkpoints_json', patch.config, ({ checkpoints }) => nullableJson(checkpoints))
  assign(out, 'handoff_json', patch.config, ({ handoff }) => nullableJson(handoff))
  assign(out, 'referee_json', patch.config, ({ referee }) => nullableJson(referee))
  assign(out, 'state', patch.state, identity)
  assign(out, 'pause_reason', patch.pauseReason, encodePauseReason)
  assign(out, 'adaptive_pause_reason', patch.pauseReason, encodeAdaptivePauseReason)
  assign(out, 'checkpoint_pause_reason', patch.pauseReason, encodeCheckpointPauseReason)
  assign(out, 'handoff_pause_reason', patch.pauseReason, encodeHandoffPauseReason)
  assign(out, 'pause_detail', patch.pauseDetail, identity)
  assign(out, 'tab_id', patch.tabId, identity)
  assign(out, 'pane_key', patch.paneKey, identity)
  assign(out, 'pty_id', patch.ptyId, identity)
  assign(out, 'detached', patch.detached, (value) => (value ? 1 : 0))
  assign(out, 'iterations_completed', patch.iterationsCompleted, identity)
  assign(out, 'active_ms', patch.activeMs, identity)
  assign(out, 'cost_usd', patch.costUsd, identity)
  assign(out, 'skipped_ticks', patch.skippedTicks, identity)
  assign(out, 'next_iteration_at', patch.nextIterationAt, identity)
  assign(out, 'ended_at', patch.endedAt, identity)
  assign(out, 'reviewed_hits_through', patch.reviewedHitsThrough, identity)
  assign(out, 'explored_through', patch.exploredThrough, identity)
  return out
}

export function parseJson<T>(schema: z.ZodType<T>, text: string): T {
  return schema.parse(JSON.parse(text))
}

export function tail(text: string, limit: number): string {
  return text.length > limit ? text.slice(text.length - limit) : text
}

export function boundCheck(check: CheckOutcome): CheckOutcome {
  return {
    ...check,
    stdoutTail: tail(check.stdoutTail, CHECK_OUTPUT_TAIL_LIMIT),
    stderrTail: tail(check.stderrTail, CHECK_OUTPUT_TAIL_LIMIT)
  }
}

export function toStoredLoop(raw: unknown): StoredLoop {
  const row = LoopRowSchema.parse(raw)
  if (!isTuiAgent(row.agent)) {
    throw new Error(`Loop ${row.id} has unknown agent "${row.agent}"`)
  }
  const config = withStoredBudget(parseJson(LoopConfigSchema, row.config_json), row)
  const adaptive =
    row.adaptive_json === null ? null : parseJson(AdaptiveLoopConfigSchema, row.adaptive_json)
  const checkpoints =
    row.checkpoints_json === null
      ? null
      : parseJson(LoopCheckpointPolicySchema, row.checkpoints_json)
  return {
    ...adaptiveFieldsOf(row),
    id: row.id,
    worktreeId: row.worktree_id,
    workspaceKind: row.workspace_kind,
    executionHostId: row.execution_host_id,
    name: row.name,
    slug: row.slug,
    agent: row.agent,
    launchOverrides:
      row.launch_overrides_json === null
        ? null
        : parseJson(LoopLaunchOverridesSchema, row.launch_overrides_json),
    preset: row.preset,
    config: {
      ...config,
      ...(adaptive ? { adaptive } : {}),
      ...(checkpoints ? { checkpoints } : {}),
      ...(row.handoff_json === null
        ? {}
        : { handoff: parseJson(LoopHandoffConfigSchema, row.handoff_json) }),
      ...(row.referee_json === null
        ? {}
        : { referee: parseJson(LoopRefereeConfigSchema, row.referee_json) })
    },
    state: row.state,
    pauseReason:
      row.handoff_pause_reason ??
      row.checkpoint_pause_reason ??
      row.adaptive_pause_reason ??
      row.pause_reason,
    pauseDetail: row.pause_detail,
    tabId: row.tab_id,
    paneKey: row.pane_key,
    ptyId: row.pty_id,
    detached: row.detached === 1,
    iterationsCompleted: row.iterations_completed,
    activeMs: row.active_ms,
    costUsd: row.cost_usd,
    skippedTicks: row.skipped_ticks,
    nextIterationAt: row.next_iteration_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
    objective:
      row.objective_revision === null || row.since_json === null
        ? null
        : ObjectiveRevisionSchema.parse({
            revision: row.objective_revision,
            since: JSON.parse(row.since_json)
          }),
    reviewedHitsThrough: row.reviewed_hits_through,
    restoreEpoch: row.restore_epoch,
    exploredThrough: row.explored_through
  }
}

export function toStoredIteration(raw: unknown): StoredIteration {
  const row = IterationRowSchema.parse(raw)
  return {
    loopId: row.loop_id,
    n: row.n,
    attempt: row.attempt,
    promptSent: row.prompt_sent,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    endReason: row.end_reason,
    check: row.check_json === null ? null : parseJson(CheckOutcomeSchema, row.check_json),
    evaluator:
      row.evaluator_json === null ? null : parseJson(EvaluatorVerdictSchema, row.evaluator_json),
    diff: row.diff_json === null ? null : parseJson(DiffStatsSchema, row.diff_json),
    costUsd: row.cost_usd,
    markers:
      row.markers_json === null ? [] : parseJson(z.array(ParsedMarkerSchema), row.markers_json),
    outputTail: row.output_tail,
    treeBefore: row.tree_before,
    treeAfter: row.tree_after,
    protectedPathHits:
      row.protected_path_hits_json === null
        ? []
        : parseJson(z.array(z.string()), row.protected_path_hits_json),
    checkpointCommit: row.checkpoint_commit,
    error: row.error,
    queueClaim: row.queue_claim
  }
}

export function toQueueItem(raw: unknown): QueueItem {
  const row = QueueRowSchema.parse(raw)
  return {
    loopId: row.loop_id,
    id: row.id,
    position: row.position,
    body: row.body,
    state: row.state,
    claim: row.claim
  }
}

export function toSteerNote(raw: unknown): SteerNote {
  const row = SteerNoteRowSchema.parse(raw)
  return {
    loopId: row.loop_id,
    id: row.id,
    body: row.body,
    createdAt: row.created_at,
    consumedByIteration: row.consumed_by_iteration
  }
}
