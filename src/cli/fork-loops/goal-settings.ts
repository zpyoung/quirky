import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import { BUDGET_NEEDS_ADAPTIVE } from '../../shared/fork-loops/loop-budget-config'
import {
  missingLoopSettingCapability,
  type LoopSettingCapability
} from '../../shared/fork-loops/loop-config-capabilities'
import type { LoopConfig, LoopEditPatch } from '../../shared/fork-loops/loop-types'
import { RuntimeClientError } from '../runtime/types'
import { readAdaptiveOptions, type LoopGoalSource } from './adaptive-options'
import { readBudgetOptions } from './budget-options'

const MISSING_SETTING_TEXT: Record<LoopSettingCapability, string> = {
  [LOOPS_ADAPTIVE_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support Adaptive loops. Update Quirky on the host, or retry without --objective.",
  [LOOPS_BUDGET_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support loop budgets. Update Quirky on the host, or retry without the budget flags.",
  [LOOPS_RUBRIC_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't judge a rubric. Update Quirky on the host, or retry without --rubric-file."
}

export type GoalSettings = Pick<LoopEditPatch, 'adaptive' | 'budget'>

/** The goal and budget the flags ask for, refused here when the host would reject or drop them. */
export async function readGoalSettings(
  flags: Map<string, string | boolean>,
  capabilities: readonly string[],
  source: LoopGoalSource & { currentBudget?: LoopConfig['budget'] }
): Promise<GoalSettings> {
  const adaptive = await readAdaptiveOptions(flags, source)
  const requestedBudget = readBudgetOptions(flags, source.currentBudget)
  const budget = adaptive === null && source.currentBudget ? null : requestedBudget
  const staysAdaptive = adaptive ?? (adaptive === undefined && source.current?.adaptive)
  if (requestedBudget && !staysAdaptive) {
    throw new RuntimeClientError('invalid_argument', BUDGET_NEEDS_ADAPTIVE)
  }
  const settings: GoalSettings = {
    ...(adaptive === undefined ? {} : { adaptive }),
    ...(budget === undefined ? {} : { budget })
  }
  const missing = missingLoopSettingCapability(settings, capabilities)
  if (missing) {
    throw new RuntimeClientError('incompatible_runtime', MISSING_SETTING_TEXT[missing])
  }
  return settings
}
