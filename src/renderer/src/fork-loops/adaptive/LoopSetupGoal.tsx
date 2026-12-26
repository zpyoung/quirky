import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import { LOOP_DRAFT_PROMPT_LIMIT } from '../../../../shared/fork-loops/adaptive-loop-api'
import type { LoopConfig } from '../../../../shared/fork-loops/loop-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { loopHostApi } from '../loop-host-api'
import type { LoopSetupDraft } from '../LoopSetupAdvancedFields'
import type { AdaptiveDraft, AdaptiveFieldError } from './adaptive-draft-state'
import type { AdaptiveHostSupport } from './adaptive-host-support'
import { AdaptiveGoalSection } from './AdaptiveGoalSection'
import { AdaptiveSuggestion } from './AdaptiveSuggestion'
import { applyObjectiveSuggestion } from './apply-objective-suggestion'

function promptText(draft: LoopSetupDraft): string {
  const text =
    draft.preset === 'queue'
      ? draft.queueItems.map(({ body }) => body.trim()).join('\n\n')
      : draft.prompt
  return text.trim().slice(0, LOOP_DRAFT_PROMPT_LIMIT)
}

export function LoopSetupGoal({
  draft,
  goal,
  update,
  errors,
  adaptive,
  caps,
  support,
  rubricProblem,
  budgetProblem,
  worktreeId,
  agent,
  host,
  showCost
}: {
  draft: LoopSetupDraft
  goal: AdaptiveDraft
  update: (patch: Partial<LoopSetupDraft>) => void
  errors: ReadonlySet<AdaptiveFieldError>
  adaptive: AdaptiveLoopConfig | null
  caps: LoopConfig['caps']
  support: AdaptiveHostSupport
  rubricProblem: string | null
  budgetProblem: string | null
  worktreeId: string
  agent: TuiAgent | null
  host: RuntimeClientTarget | null
  showCost: boolean
}): React.JSX.Element {
  const prompt = promptText(draft)
  return (
    <AdaptiveGoalSection
      draft={goal}
      errors={errors}
      update={(patch) => update({ adaptive: { ...goal, ...patch } })}
      idPrefix="loop-setup"
      isQueue={draft.preset === 'queue'}
      adaptive={adaptive}
      caps={caps}
      hostJudgesRubrics={support.rubric}
      agent={agent}
      assessorSupported={support.rubricAssessor}
      rubricProblem={rubricProblem}
      budgetProblem={budgetProblem}
      suggestion={
        support.suggestions && host && agent ? (
          <AdaptiveSuggestion
            canAsk={prompt !== ''}
            onAsk={() => loopHostApi(host).draftObjective({ worktreeId, agent, prompt })}
            onUse={(suggestion) => {
              const { patch, kept } = applyObjectiveSuggestion(draft, suggestion, showCost)
              update(patch)
              return kept
            }}
          />
        ) : null
      }
    />
  )
}
