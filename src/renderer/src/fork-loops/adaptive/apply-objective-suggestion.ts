import type { LoopObjectiveDraft } from '../../../../shared/fork-loops/adaptive-loop-api'
import type { LoopSetupDraft } from '../LoopSetupAdvancedFields'
import {
  adaptiveDraftFrom,
  carriesScript,
  createAdaptiveDraft,
  type AdaptiveDraft
} from './adaptive-draft-state'

export type ObjectiveSuggestion = Extract<LoopObjectiveDraft, { ok: true }>

/** What the user already set, which a suggestion never replaces. */
export type KeptSetting =
  | 'goal'
  | 'constraints'
  | 'maxIterations'
  | 'maxActiveMinutes'
  | 'maxCostUsd'

const GOAL_TEXT_FIELDS = [
  'checks',
  'judgedCondition',
  'metricCommand',
  'metricUnit',
  'metricField',
  'minimumChange',
  'target',
  'healthyMin',
  'healthyMax'
] as const satisfies readonly (keyof AdaptiveDraft)[]

// filled in from the start, so only a changed one was set by the user
const PRESET_FIELDS = [
  'checksOnClaim',
  'sampleEveryMinutes',
  'recoverySamples'
] as const satisfies readonly (keyof AdaptiveDraft)[]

function isGoalEmpty(draft: AdaptiveDraft, suggested: AdaptiveDraft['goal']): boolean {
  return (
    GOAL_TEXT_FIELDS.every((field) => draft[field].trim() === '') &&
    draft.rubric.kind === 'none' &&
    draft.tradeoffs.length === 0 &&
    !carriesScript(draft) &&
    // the type is preset too, so only a changed one was chosen
    (draft.goal === suggested || draft.goal === createAdaptiveDraft().goal)
  )
}

/** Fills empty fields only: it can't replace a goal, or raise or clear a limit, that is set. */
export function applyObjectiveSuggestion(
  draft: LoopSetupDraft,
  suggestion: ObjectiveSuggestion,
  showCost: boolean
): { patch: Partial<LoopSetupDraft>; kept: KeptSetting[] } {
  const current = draft.adaptive ?? createAdaptiveDraft()
  const suggested = adaptiveDraftFrom(suggestion.adaptive, {})
  const kept: KeptSetting[] = []
  const next: AdaptiveDraft = { ...current, enabled: true }

  if (isGoalEmpty(current, suggested.goal)) {
    const preset = createAdaptiveDraft()
    const changed = PRESET_FIELDS.filter((field) => current[field] !== preset[field])
    Object.assign(next, {
      ...suggested,
      ...Object.fromEntries(changed.map((field) => [field, current[field]])),
      eachQueueItem: current.eachQueueItem,
      constraints: current.constraints,
      confirmReadings: current.confirmReadings,
      finalCheckCostUsd: current.finalCheckCostUsd,
      finalCheckMinutes: current.finalCheckMinutes,
      keepOutputs: current.keepOutputs,
      recovery: current.recovery,
      worseIterations: current.worseIterations,
      asksBeforeReset: current.asksBeforeReset,
      maxResets: current.maxResets,
      maxConcurrency: current.maxConcurrency,
      agents: current.agents,
      race: current.race
    })
  } else {
    kept.push('goal')
  }
  if (current.constraints.trim() === '') {
    next.constraints = suggested.constraints
  } else if (suggested.constraints !== '') {
    kept.push('constraints')
  }

  const limits: Partial<LoopSetupDraft> = {}
  for (const key of ['maxIterations', 'maxActiveMinutes', 'maxCostUsd'] as const) {
    const value = suggestion.caps[key]
    if (value === undefined || (key === 'maxCostUsd' && !showCost)) {
      continue
    }
    if (draft[key].trim() === '') {
      limits[key] = String(value)
    } else if (draft[key].trim() !== String(value)) {
      kept.push(key)
    }
  }
  return { patch: { ...limits, adaptive: next }, kept }
}
