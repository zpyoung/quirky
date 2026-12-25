import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY,
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_RACES_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import { BUDGET_NEEDS_ADAPTIVE } from '../../shared/fork-loops/loop-budget-config'
import {
  missingLoopSettingCapability,
  type LoopSettingCapability
} from '../../shared/fork-loops/loop-config-capabilities'
import type { LoopConfig, LoopEditPatch } from '../../shared/fork-loops/loop-types'
import { RuntimeClientError } from '../runtime/types'
import { readAdaptiveOptions, type LoopGoalSource } from './adaptive-options'
import { readAgentPlanOption, readRaceOption } from './agent-race-options'
import { readBudgetOptions } from './budget-options'
import { readCheckpointPolicy } from './tradeoff-options'

export const MISSING_SETTING_TEXT: Record<LoopSettingCapability, string> = {
  [LOOPS_ADAPTIVE_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support Adaptive loops. Update Quirky on the host, or retry without --objective.",
  [LOOPS_BUDGET_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support loop budgets. Update Quirky on the host, or retry without the budget flags.",
  [LOOPS_RUBRIC_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't judge a rubric. Update Quirky on the host, or retry without --rubric-file.",
  [LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't keep loop checkpoints. Update Quirky on the host, or retry without --tradeoffs-file and --keep-output.",
  [LOOPS_TRADEOFFS_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't compare results on several numbers. Update Quirky on the host, or retry without --tradeoffs-file.",
  [LOOPS_AGENTS_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't change a loop's approach or run a critic. Update Quirky on the host, or retry without --exploration and --agents-file.",
  [LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't hand a loop to another agent. Update Quirky on the host, or retry without other agents in --exploration and --agents-file.",
  [LOOPS_RACES_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't race approaches. Update Quirky on the host, or retry without --race."
}

export type GoalSettings = Pick<
  LoopEditPatch,
  'adaptive' | 'agents' | 'budget' | 'checkpoints' | 'race'
>

type GoalSettingsSource = Omit<LoopGoalSource, 'current'> & {
  /** The loop being edited; absent when one is being created. */
  current?: LoopConfig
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
  const settings: GoalSettings = {
    ...(adaptive === undefined ? {} : { adaptive }),
    ...(budget === undefined ? {} : { budget }),
    ...(checkpoints === undefined ? {} : { checkpoints }),
    ...(agents === undefined ? {} : { agents }),
    ...(race === undefined ? {} : { race })
  }
  const missing = missingLoopSettingCapability(settings, capabilities)
  if (missing) {
    throw new RuntimeClientError('incompatible_runtime', MISSING_SETTING_TEXT[missing])
  }
  return settings
}
