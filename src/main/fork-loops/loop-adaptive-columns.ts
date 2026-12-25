import { z } from 'zod'
import { LoopAgentPlanSchema } from '../../shared/fork-loops/loop-agent-plan'
import { LoopBudgetConfigSchema } from '../../shared/fork-loops/loop-budget-config'
import { LoopCheckpointPolicySchema } from '../../shared/fork-loops/loop-checkpoint-policy'
import { LoopHandoffConfigSchema } from '../../shared/fork-loops/loop-handoff'
import { LoopRaceConfigSchema } from '../../shared/fork-loops/loop-race-config'
import { LoopRefereeConfigSchema } from '../../shared/fork-loops/loop-referee'
import { LoopResetApprovalSchema } from '../../shared/fork-loops/loop-reset-approval'
import type { LoopRevisions } from '../../shared/fork-loops/loop-owner-decision'
import type { LoopConfig, LoopState } from '../../shared/fork-loops/loop-types'
import { structuralValuesEqualIgnoringUndefined } from '../../shared/structural-value-equality'
import type Database from '../sqlite/sync-database'

/** What a loop's row holds for its budget, agents and races, and for anyone acting on what they last saw of it. */
export type LoopAdaptiveFields = {
  /** Adaptive loops only: time spent waiting on pacing, limit resets or people. */
  externalWaitMs: number
  /** Adaptive loops only: someone asked for a pause or stop since the last resume, whatever paused it. */
  pauseRequested: boolean
  revisions: LoopRevisions
  /** The last critic review a person has resumed past; a loop's own agent can't move it. */
  criticReviewedThrough: number
  /** Every terminal a loop with an agent plan ran an agent in, for telling its own agents apart. */
  agentPanes: LoopAgentPane[]
}

const LoopAgentPaneSchema = z.object({
  paneKey: z.string().nullable(),
  ptyId: z.string().nullable()
})
/** Where an agent of the loop runs or ran: its own turn, or one worker of a race. */
export type LoopAgentPane = z.infer<typeof LoopAgentPaneSchema>

export const ADAPTIVE_READ_COLUMNS = `checkpoints_json, budget_json, handoff_json, referee_json, race_json,
  reset_approval_json, external_wait_ms, pause_requested,
  config_revision, action_revision, agent_plan_json, critic_reviewed_through,
  (SELECT json_group_array(json_object('paneKey', pane_key, 'ptyId', pty_id))
   FROM loop_agent_sessions WHERE loop_id = loops.id) AS agent_panes_json`

export const ADAPTIVE_ROW_SHAPE = {
  checkpoints_json: z.string().nullable(),
  budget_json: z.string().nullable(),
  handoff_json: z.string().nullable(),
  referee_json: z.string().nullable(),
  race_json: z.string().nullable(),
  reset_approval_json: z.string().nullable(),
  external_wait_ms: z.number(),
  pause_requested: z.number(),
  config_revision: z.number(),
  action_revision: z.number(),
  agent_plan_json: z.string().nullable(),
  critic_reviewed_through: z.number(),
  agent_panes_json: z.string()
}
type AdaptiveRow = z.infer<z.ZodObject<typeof ADAPTIVE_ROW_SHAPE>>

export function adaptiveFieldsOf(row: AdaptiveRow): LoopAdaptiveFields {
  return {
    externalWaitMs: row.external_wait_ms,
    pauseRequested: row.pause_requested === 1,
    revisions: { action: row.action_revision, config: row.config_revision },
    criticReviewedThrough: row.critic_reviewed_through,
    agentPanes: z.array(LoopAgentPaneSchema).parse(JSON.parse(row.agent_panes_json))
  }
}

function stored<K extends keyof LoopConfig>(
  key: K,
  schema: z.ZodType<LoopConfig[K]>,
  json: string | null
): Partial<LoopConfig> {
  return json === null ? {} : { [key]: schema.parse(JSON.parse(json)) }
}

/** The stored config with the settings that older builds can't parse as part of `config_json`. */
export function withStoredSettings(config: LoopConfig, row: AdaptiveRow): LoopConfig {
  return {
    ...config,
    ...stored('checkpoints', LoopCheckpointPolicySchema, row.checkpoints_json),
    ...stored('budget', LoopBudgetConfigSchema, row.budget_json),
    ...stored('handoff', LoopHandoffConfigSchema, row.handoff_json),
    ...stored('referee', LoopRefereeConfigSchema, row.referee_json),
    ...stored('agents', LoopAgentPlanSchema, row.agent_plan_json),
    ...stored('race', LoopRaceConfigSchema, row.race_json),
    ...stored('resetApproval', LoopResetApprovalSchema, row.reset_approval_json)
  }
}

export function adaptiveAssignments(
  patch: Partial<LoopAdaptiveFields> & { config?: LoopConfig }
): [string, Database.BindValue][] {
  const out: [string, Database.BindValue][] = []
  if (patch.config) {
    out.push(...settingColumns(patch.config))
  }
  if (patch.externalWaitMs !== undefined) {
    out.push(['external_wait_ms', patch.externalWaitMs])
  }
  if (patch.pauseRequested !== undefined) {
    out.push(['pause_requested', patch.pauseRequested ? 1 : 0])
  }
  if (patch.criticReviewedThrough !== undefined) {
    out.push(['critic_reviewed_through', patch.criticReviewedThrough])
  }
  return out
}

function settingColumns(config: LoopConfig): [string, string | null][] {
  const settings = [
    ['checkpoints_json', config.checkpoints],
    ['budget_json', config.budget],
    ['handoff_json', config.handoff],
    ['referee_json', config.referee],
    ['agent_plan_json', config.agents],
    ['race_json', config.race],
    ['reset_approval_json', config.resetApproval]
  ] as const
  return settings.map(([column, value]) => [column, value ? JSON.stringify(value) : null])
}

export function insertSettings(db: Database.Database, loopId: string, config: LoopConfig): void {
  const columns = settingColumns(config)
  db.prepare(
    `UPDATE loops SET ${columns.map(([column]) => `${column} = ?`).join(', ')} WHERE id = ?`
  ).run(...columns.map(([, value]) => value), loopId)
}

/** Moves the counters that `patch` moves; see `LoopRevisions`. */
export function revisionAssignments(
  current: LoopAdaptiveFields & { config: LoopConfig; state: LoopState },
  patch: { config?: LoopConfig; state?: LoopState }
): [string, Database.BindValue][] {
  const isEdited =
    patch.config !== undefined &&
    !structuralValuesEqualIgnoringUndefined(current.config, patch.config)
  const settles = (state: LoopState): boolean => state !== 'running' && state !== 'needs-you'
  const acted =
    patch.state !== undefined &&
    patch.state !== current.state &&
    (settles(patch.state) || settles(current.state))
  const { action, config } = current.revisions
  return [
    ['action_revision', action + (isEdited || acted ? 1 : 0)],
    ['config_revision', config + (isEdited ? 1 : 0)]
  ]
}
