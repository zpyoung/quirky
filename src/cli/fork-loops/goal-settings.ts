import { BUDGET_NEEDS_ADAPTIVE } from '../../shared/fork-loops/loop-budget-config'
import type { LoopConfig, LoopEditPatch } from '../../shared/fork-loops/loop-types'
import { RuntimeClientError } from '../runtime/types'
import { readAdaptiveOptions, type LoopGoalSource } from './adaptive-options'
import { readAgentPlanOption, readRaceOption } from './agent-race-options'
import { readBudgetOptions } from './budget-options'
import { requireLoopSettingSupport } from './loop-setting-support'
import { readResetApprovalOption } from './reset-approval-option'
import { readCheckpointPolicy } from './tradeoff-options'

export type GoalSettings = Pick<
  LoopEditPatch,
  'adaptive' | 'agents' | 'budget' | 'checkpoints' | 'race' | 'resetApproval'
>

type GoalSettingsSource = Omit<LoopGoalSource, 'current'> & {
  /** The loop being edited; absent when one is being created. */
  current?: LoopConfig
  /** Saved with the loop's other switches, but it needs the same check here. */
  flowQueries?: boolean
}

/** The goal and its limits as the flags ask, refused here when the host would reject or drop them. */
export async function readGoalSettings(
  flags: Map<string, string | boolean>,
  capabilities: readonly string[],
  source: GoalSettingsSource
): Promise<GoalSettings> {
  const { current } = source
  const adaptive = await readAdaptiveOptions(flags, source)
  const requestedBudget = readBudgetOptions(flags, current?.budget)
  const budget = adaptive === null && current?.budget ? null : requestedBudget
  const goal = adaptive === undefined ? current?.adaptive : adaptive
  if (requestedBudget && !goal) {
    throw new RuntimeClientError('invalid_argument', BUDGET_NEEDS_ADAPTIVE)
  }
  const checkpoints = readCheckpointPolicy(flags, goal, current?.checkpoints)
  const agents = await readAgentPlanOption(flags, source.cwd, current?.agents)
  const race = await readRaceOption(flags, source.cwd)
  const resetApproval = readResetApprovalOption(flags, goal)
  // a new loop has nothing to turn off, and only an edit may say so
  const isSent = (value: unknown): boolean =>
    value !== undefined && (value !== null || current !== undefined)
  const settings: GoalSettings = {
    ...(adaptive === undefined ? {} : { adaptive }),
    ...(budget === undefined ? {} : { budget }),
    ...(isSent(checkpoints) ? { checkpoints } : {}),
    ...(agents === undefined ? {} : { agents }),
    ...(race === undefined ? {} : { race }),
    ...(isSent(resetApproval) ? { resetApproval } : {})
  }
  requireLoopSettingSupport({ ...settings, flowQueries: source.flowQueries }, capabilities)
  return settings
}
