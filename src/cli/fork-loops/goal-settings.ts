import { BUDGET_NEEDS_ADAPTIVE } from '../../shared/fork-loops/loop-budget-config'
import type { LoopConfig, LoopEditPatch } from '../../shared/fork-loops/loop-types'
import { RuntimeClientError } from '../runtime/types'
import { readAdaptiveOptions, type LoopGoalSource } from './adaptive-options'
import { readBudgetOptions } from './budget-options'
import { requireLoopSettingSupport } from './loop-setting-support'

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
  requireLoopSettingSupport(settings, capabilities)
  return settings
}
