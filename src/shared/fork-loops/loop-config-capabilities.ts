import type { AdaptiveLoopConfig } from './adaptive-objective'
import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_RUNTIME_CAPABILITY
} from './capability'
import type { LoopEditPatch } from './loop-types'

export type LoopSettingCapability =
  | typeof LOOPS_ADAPTIVE_RUNTIME_CAPABILITY
  | typeof LOOPS_BUDGET_RUNTIME_CAPABILITY
  | typeof LOOPS_RUBRIC_RUNTIME_CAPABILITY

export function hasRubric(adaptive: AdaptiveLoopConfig | null | undefined): boolean {
  return (
    adaptive?.objective.kind === 'complete' &&
    adaptive.objective.signals.some(({ probe }) => probe.kind === 'rubric')
  )
}

/** The first thing `settings` needs that the host doesn't have; an older host rejects the key. */
export function missingLoopSettingCapability(
  settings: Pick<LoopEditPatch, 'adaptive' | 'budget'>,
  capabilities: readonly string[]
): LoopSettingCapability | null {
  const needed: LoopSettingCapability[] = [
    ...(settings.adaptive === undefined ? [] : [LOOPS_ADAPTIVE_RUNTIME_CAPABILITY]),
    ...(settings.budget === undefined ? [] : [LOOPS_BUDGET_RUNTIME_CAPABILITY]),
    ...(hasRubric(settings.adaptive) ? [LOOPS_RUBRIC_RUNTIME_CAPABILITY] : [])
  ]
  return needed.find((capability) => !capabilities.includes(capability)) ?? null
}
