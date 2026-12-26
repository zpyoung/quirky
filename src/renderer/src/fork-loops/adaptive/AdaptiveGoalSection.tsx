import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { translate } from '@/i18n/i18n'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import { rubricAssessorBinary } from '../../../../shared/fork-loops/loop-judge-support'
import type { LoopConfig } from '../../../../shared/fork-loops/loop-types'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { SelectField, TextField } from '../LoopLabeledFields'
import {
  canProveQueueItems,
  draftLines,
  type AdaptiveDraft,
  type AdaptiveFieldError,
  type AdaptiveGoalKind
} from './adaptive-draft-state'
import { goalText } from './adaptive-goal-text'
import { AdaptivePlanPreview } from './AdaptivePlanPreview'
import { CompleteGoalFields } from './CompleteGoalFields'
import { ImproveGoalFields, MaintainGoalFields } from './MetricGoalFields'

const GOALS: readonly AdaptiveGoalKind[] = ['complete', 'improve', 'maintain']

type AdaptiveGoalSectionProps = {
  draft: AdaptiveDraft
  errors: ReadonlySet<AdaptiveFieldError>
  update: (patch: Partial<AdaptiveDraft>) => void
  idPrefix: string
  isQueue: boolean
  /** The goal as it would be sent; null while a field is missing. */
  adaptive: AdaptiveLoopConfig | null
  caps: LoopConfig['caps']
  hostJudgesRubrics: boolean
  /** The loop's agent; a rubric needs an explicit separate judge when its own judge is not tool-free. */
  agent: TuiAgent | null
  /** Whether the host accepts an explicitly selected separate rubric judge. */
  assessorSupported: boolean
  rubricProblem: string | null
  /** Why the host would refuse these limits. */
  budgetProblem?: string | null
  suggestion?: React.ReactNode
}

/** What an adaptive loop is trying to reach, with a preview of what the host will measure. */
export function AdaptiveGoalSection({
  isQueue,
  adaptive,
  caps,
  hostJudgesRubrics,
  agent,
  assessorSupported,
  rubricProblem,
  budgetProblem = null,
  suggestion,
  ...fields
}: AdaptiveGoalSectionProps): React.JSX.Element {
  const { draft, errors, update, idPrefix } = fields
  const separateJudgeNeeded = agent !== null && rubricAssessorBinary(agent, undefined) === null
  const assessorProps = { separateJudgeNeeded, assessorSupported }
  const title = translate('fork.loops.adaptive.goal.title', 'Goal')
  return (
    <section aria-label={title} className="space-y-4">
      {suggestion}
      <div className="space-y-2">
        <ToggleGroup
          type="single"
          variant="segmented"
          spacing={1}
          size="sm"
          className="grid w-full grid-cols-3"
          aria-label={title}
          value={draft.goal}
          onValueChange={(value) => {
            const goal = GOALS.find((candidate) => candidate === value)
            if (goal) {
              update({ goal })
            }
          }}
        >
          {GOALS.map((goal) => (
            <ToggleGroupItem key={goal} value={goal}>
              <span className="text-xs">{goalText(goal).label}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <p className="text-xs text-muted-foreground">{goalText(draft.goal).hint}</p>
      </div>
      {isQueue && canProveQueueItems(draft) ? (
        <SelectField
          label={translate('fork.loops.adaptive.goal.scope', 'The goal is about')}
          value={draft.eachQueueItem ? 'queue-item' : 'loop'}
          options={[
            {
              value: 'queue-item',
              label: translate('fork.loops.adaptive.goal.scopeItem', 'Each queue item')
            },
            {
              value: 'loop',
              label: translate('fork.loops.adaptive.goal.scopeLoop', 'The whole loop')
            }
          ]}
          onChange={(value) => update({ eachQueueItem: value === 'queue-item' })}
        />
      ) : null}
      {draft.goal === 'complete' ? (
        <CompleteGoalFields
          {...fields}
          hostJudgesRubrics={hostJudgesRubrics}
          {...assessorProps}
          rubricProblem={rubricProblem}
        />
      ) : draft.goal === 'improve' ? (
        <ImproveGoalFields
          {...fields}
          hostJudgesRubrics={hostJudgesRubrics}
          {...assessorProps}
          rubricProblem={rubricProblem}
        />
      ) : (
        <MaintainGoalFields {...fields} />
      )}
      <TextField
        id={`${idPrefix}-constraints`}
        rows={2}
        label={translate('fork.loops.adaptive.goal.constraints', 'Constraints')}
        hint={translate(
          'fork.loops.adaptive.goal.constraintsHint',
          'Must also hold: one command per line. A result that breaks one never counts.'
        )}
        value={draft.constraints}
        onChange={(constraints) => update({ constraints })}
      />
      {errors.has('goal') ? (
        <p role="alert" className="text-xs text-destructive">
          {translate(
            'fork.loops.adaptive.error.goal',
            'These settings contradict each other. Check that a target and its checks fit together.'
          )}
        </p>
      ) : null}
      {budgetProblem === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {budgetProblem}
        </p>
      )}
      {draftLines(draft.checks).length > 0 && draft.goal !== 'complete' ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.goal.checksUnused',
            "The required checks belong to a Complete goal, so this goal doesn't use them."
          )}
        </p>
      ) : null}
      <AdaptivePlanPreview adaptive={adaptive} caps={caps} />
    </section>
  )
}
