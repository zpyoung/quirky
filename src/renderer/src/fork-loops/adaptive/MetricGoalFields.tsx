import { translate } from '@/i18n/i18n'
import { SelectField, TextField } from '../LoopLabeledFields'
import type { AdaptiveDraft, AdaptiveFieldError } from './adaptive-draft-state'
import { RubricCriteriaFields } from './RubricCriteriaFields'

export type GoalFieldsProps = {
  draft: AdaptiveDraft
  errors: ReadonlySet<AdaptiveFieldError>
  update: (patch: Partial<AdaptiveDraft>) => void
  idPrefix: string
}

export type RubricGoalFieldsProps = GoalFieldsProps & {
  hostJudgesRubrics: boolean
  separateJudgeNeeded: boolean
  assessorSupported: boolean
  rubricProblem: string | null
}

function numberError(): string {
  return translate('fork.loops.adaptive.error.number', 'Enter a number.')
}

function MetricCommandFields({
  draft,
  errors,
  update,
  idPrefix
}: GoalFieldsProps): React.JSX.Element {
  return (
    <>
      <TextField
        id={`${idPrefix}-metric-command`}
        label={translate('fork.loops.adaptive.metric.command', 'Command that prints the number')}
        hint={translate(
          'fork.loops.adaptive.metric.commandHint',
          'Runs in the workspace. Quirky reads the number on its last line.'
        )}
        value={draft.metricCommand}
        error={
          errors.has('metricCommand')
            ? translate('fork.loops.adaptive.error.command', 'Enter a command.')
            : undefined
        }
        onChange={(metricCommand) => update({ metricCommand })}
      />
      <TextField
        id={`${idPrefix}-metric-unit`}
        label={translate('fork.loops.adaptive.metric.unit', 'Unit')}
        placeholder={translate('fork.loops.adaptive.metric.unitPlaceholder', 'ms')}
        value={draft.metricUnit}
        error={
          errors.has('metricUnit')
            ? translate('fork.loops.adaptive.error.unit', 'Enter a unit of up to 40 characters.')
            : undefined
        }
        onChange={(metricUnit) => update({ metricUnit })}
      />
    </>
  )
}

export function ImproveGoalFields({
  hostJudgesRubrics,
  separateJudgeNeeded,
  assessorSupported,
  rubricProblem,
  ...fields
}: RubricGoalFieldsProps): React.JSX.Element {
  const { draft, errors, update, idPrefix } = fields
  return (
    <div className="space-y-4">
      <MetricCommandFields {...fields} />
      <SelectField
        label={translate('fork.loops.adaptive.improve.better', 'Better when')}
        value={draft.better}
        options={[
          { value: 'lower', label: translate('fork.loops.adaptive.improve.lower', 'Lower') },
          { value: 'higher', label: translate('fork.loops.adaptive.improve.higher', 'Higher') }
        ]}
        onChange={(value) => update({ better: value === 'higher' ? 'higher' : 'lower' })}
      />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          inputMode="decimal"
          id={`${idPrefix}-minimum-change`}
          label={translate(
            'fork.loops.adaptive.improve.minimumChange',
            'Smallest change that counts'
          )}
          value={draft.minimumChange}
          error={
            errors.has('minimumChange')
              ? translate('fork.loops.adaptive.error.aboveZero', 'Enter a number above 0.')
              : undefined
          }
          onChange={(minimumChange) => update({ minimumChange })}
        />
        <TextField
          inputMode="decimal"
          id={`${idPrefix}-target`}
          label={translate('fork.loops.adaptive.improve.target', 'Target (optional)')}
          value={draft.target}
          error={errors.has('target') ? numberError() : undefined}
          onChange={(target) => update({ target })}
        />
      </div>
      {draft.target.trim() === '' ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.improve.noTarget',
            'Without a target, the loop runs until a limit is reached or you stop it.'
          )}
        </p>
      ) : null}
      <RubricCriteriaFields
        rubric={draft.rubric}
        comparesVersions
        hostJudgesRubrics={hostJudgesRubrics}
        separateJudgeNeeded={separateJudgeNeeded}
        assessorSupported={assessorSupported}
        rubricAssessor={draft.rubricAssessor}
        onAssessorChange={(value) =>
          update({ rubricAssessor: value === 'claude' || value === 'codex' ? value : '' })
        }
        errors={errors}
        problem={rubricProblem}
        idPrefix={idPrefix}
        onChange={(rubric) => update({ rubric })}
      />
    </div>
  )
}

export function MaintainGoalFields(props: GoalFieldsProps): React.JSX.Element {
  const { draft, errors, update, idPrefix } = props
  return (
    <div className="space-y-4">
      <MetricCommandFields {...props} />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          inputMode="decimal"
          id={`${idPrefix}-healthy-min`}
          label={translate('fork.loops.adaptive.maintain.healthyMin', 'Healthy from')}
          value={draft.healthyMin}
          error={
            errors.has('healthy')
              ? translate(
                  'fork.loops.adaptive.error.healthy',
                  'Enter a lower limit, an upper limit or both.'
                )
              : undefined
          }
          onChange={(healthyMin) => update({ healthyMin })}
        />
        <TextField
          inputMode="decimal"
          id={`${idPrefix}-healthy-max`}
          label={translate('fork.loops.adaptive.maintain.healthyMax', 'Healthy to')}
          value={draft.healthyMax}
          onChange={(healthyMax) => update({ healthyMax })}
        />
      </div>
      <TextField
        inputMode="numeric"
        id={`${idPrefix}-sample-every`}
        label={translate('fork.loops.adaptive.maintain.sampleEvery', 'Check every (minutes)')}
        value={draft.sampleEveryMinutes}
        error={
          errors.has('sampleEveryMinutes')
            ? translate('fork.loops.setup.errorWholeNumber', 'Enter a whole number of at least 1.')
            : undefined
        }
        onChange={(sampleEveryMinutes) => update({ sampleEveryMinutes })}
      />
    </div>
  )
}
