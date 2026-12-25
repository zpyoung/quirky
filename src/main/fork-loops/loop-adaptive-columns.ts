import { z } from 'zod'
import { LoopAgentPlanSchema } from '../../shared/fork-loops/loop-agent-plan'
import { LoopBudgetConfigSchema } from '../../shared/fork-loops/loop-budget-config'
import { LoopRaceConfigSchema } from '../../shared/fork-loops/loop-race-config'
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

export const ADAPTIVE_READ_COLUMNS = `budget_json, race_json, external_wait_ms, pause_requested,
  config_revision, action_revision, agent_plan_json, critic_reviewed_through,
  (SELECT json_group_array(json_object('paneKey', pane_key, 'ptyId', pty_id))
   FROM loop_agent_sessions WHERE loop_id = loops.id) AS agent_panes_json`

export const ADAPTIVE_ROW_SHAPE = {
  budget_json: z.string().nullable(),
  race_json: z.string().nullable(),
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

/** The stored config with the settings that older builds can't parse as part of `config_json`. */
export function withStoredSettings(
  config: LoopConfig,
  { budget_json: budget, agent_plan_json: agents, race_json: race }: AdaptiveRow
): LoopConfig {
  return {
    ...config,
    ...(budget === null ? {} : { budget: LoopBudgetConfigSchema.parse(JSON.parse(budget)) }),
    ...(agents === null ? {} : { agents: LoopAgentPlanSchema.parse(JSON.parse(agents)) }),
    ...(race === null ? {} : { race: LoopRaceConfigSchema.parse(JSON.parse(race)) })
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

function settingColumns({ budget, agents, race }: LoopConfig): [string, string | null][] {
  return [
    ['budget_json', budget ? JSON.stringify(budget) : null],
    ['agent_plan_json', agents ? JSON.stringify(agents) : null],
    ['race_json', race ? JSON.stringify(race) : null]
  ]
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
