import { tradeoffMetrics, type AdaptiveLoopConfig } from './adaptive-objective'
import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY,
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_FLOW_QUERIES_RUNTIME_CAPABILITY,
  LOOPS_HANDOFF_RUNTIME_CAPABILITY,
  LOOPS_RACES_RUNTIME_CAPABILITY,
  LOOPS_REFEREE_RUNTIME_CAPABILITY,
  LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_ASSESSOR_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_SCREENSHOTS_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from './capability'
import { rotatesAgents } from './loop-agent-plan'
import type { LoopRubric } from './loop-rubric'
import type { LoopEditPatch } from './loop-types'

export type LoopSettingCapability =
  | typeof LOOPS_ADAPTIVE_RUNTIME_CAPABILITY
  | typeof LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY
  | typeof LOOPS_AGENTS_RUNTIME_CAPABILITY
  | typeof LOOPS_BUDGET_RUNTIME_CAPABILITY
  | typeof LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY
  | typeof LOOPS_RACES_RUNTIME_CAPABILITY
  | typeof LOOPS_RUBRIC_ASSESSOR_RUNTIME_CAPABILITY
  | typeof LOOPS_RUBRIC_RUNTIME_CAPABILITY
  | typeof LOOPS_RUBRIC_SCREENSHOTS_RUNTIME_CAPABILITY
  | typeof LOOPS_FLOW_QUERIES_RUNTIME_CAPABILITY
  | typeof LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
  | typeof LOOPS_HANDOFF_RUNTIME_CAPABILITY
  | typeof LOOPS_REFEREE_RUNTIME_CAPABILITY
  | typeof LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY

export type LoopSettingsByCapability = Pick<
  LoopEditPatch,
  | 'adaptive'
  | 'agents'
  | 'budget'
  | 'checkpoints'
  | 'flowQueries'
  | 'handoff'
  | 'race'
  | 'referee'
  | 'resetApproval'
>

function rubricsOf(adaptive: AdaptiveLoopConfig | null | undefined): LoopRubric[] {
  const objective = adaptive?.objective
  switch (objective?.kind) {
    case 'complete':
      return objective.signals.flatMap(({ probe }) =>
        probe.kind === 'rubric' ? [probe.rubric] : []
      )
    case 'improve':
      return objective.comparison ? [objective.comparison] : []
    default:
      return []
  }
}

export function hasRubric(adaptive: AdaptiveLoopConfig | null | undefined): boolean {
  return rubricsOf(adaptive).length > 0
}

function hasScreenshots(adaptive: AdaptiveLoopConfig | null | undefined): boolean {
  return rubricsOf(adaptive).some(({ artifacts }) =>
    artifacts.some(({ kind }) => kind === 'screenshot')
  )
}

/** The first thing `settings` needs that the host doesn't have; an older host rejects the key. */
export function missingLoopSettingCapability(
  settings: LoopSettingsByCapability,
  capabilities: readonly string[]
): LoopSettingCapability | null {
  const needed: LoopSettingCapability[] = [
    ...(settings.adaptive === undefined ? [] : [LOOPS_ADAPTIVE_RUNTIME_CAPABILITY]),
    ...(settings.budget === undefined ? [] : [LOOPS_BUDGET_RUNTIME_CAPABILITY]),
    ...(settings.checkpoints === undefined ? [] : [LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY]),
    ...(hasRubric(settings.adaptive) ? [LOOPS_RUBRIC_RUNTIME_CAPABILITY] : []),
    ...(settings.adaptive?.assessor !== undefined
      ? [LOOPS_RUBRIC_ASSESSOR_RUNTIME_CAPABILITY]
      : []),
    ...(hasScreenshots(settings.adaptive) ? [LOOPS_RUBRIC_SCREENSHOTS_RUNTIME_CAPABILITY] : []),
    ...(tradeoffMetrics(settings.adaptive?.objective).length > 0
      ? [LOOPS_TRADEOFFS_RUNTIME_CAPABILITY]
      : []),
    ...(settings.handoff === undefined ? [] : [LOOPS_HANDOFF_RUNTIME_CAPABILITY]),
    ...(settings.referee === undefined ? [] : [LOOPS_REFEREE_RUNTIME_CAPABILITY]),
    ...(settings.agents === undefined ? [] : [LOOPS_AGENTS_RUNTIME_CAPABILITY]),
    ...(settings.agents && rotatesAgents(settings.agents)
      ? [LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY]
      : []),
    ...(settings.race === undefined ? [] : [LOOPS_RACES_RUNTIME_CAPABILITY]),
    ...(settings.flowQueries === undefined ? [] : [LOOPS_FLOW_QUERIES_RUNTIME_CAPABILITY]),
    ...(settings.resetApproval === undefined ? [] : [LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY])
  ]
  return needed.find((capability) => !capabilities.includes(capability)) ?? null
}
