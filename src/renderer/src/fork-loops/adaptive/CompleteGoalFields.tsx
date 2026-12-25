import { translate } from '@/i18n/i18n'
import { CheckboxField, TextField } from '../LoopSetupAdvancedFields'
import type { GoalFieldsProps } from './MetricGoalFields'
import { RubricCriteriaFields } from './RubricCriteriaFields'
import { UnavailableSettingRow } from './UnavailableSettingRow'

export function CompleteGoalFields({
  draft,
  errors,
  update,
  idPrefix,
  hostJudgesRubrics,
  rubricProblem
}: GoalFieldsProps & {
  hostJudgesRubrics: boolean
  rubricProblem: string | null
}): React.JSX.Element {
  return (
    <div className="space-y-4">
      <TextField
        id={`${idPrefix}-checks`}
        rows={2}
        label={translate('fork.loops.adaptive.complete.checks', 'Required checks')}
        hint={translate(
          'fork.loops.adaptive.complete.checksHint',
          'One command per line. Each must exit with code 0.'
        )}
        value={draft.checks}
        error={
          errors.has('checks')
            ? translate(
                'fork.loops.adaptive.error.checks',
                'Add a required check, a condition or a rubric.'
              )
            : undefined
        }
        onChange={(checks) => update({ checks })}
      />
      {draft.checks.trim() === '' ? null : (
        <div className="space-y-1">
          <CheckboxField
            id={`${idPrefix}-checks-on-claim`}
            label={translate(
              'fork.loops.adaptive.complete.checksOnClaim',
              'Run the checks only when the agent says it is done'
            )}
            checked={draft.checksOnClaim}
            onChange={(checksOnClaim) => update({ checksOnClaim })}
          />
          <p className="text-xs text-muted-foreground">
            {translate(
              'fork.loops.adaptive.complete.claimHint',
              "The agent saying it is done starts a check. It doesn't finish the loop."
            )}
          </p>
        </div>
      )}
      <TextField
        id={`${idPrefix}-condition`}
        rows={2}
        label={translate('fork.loops.adaptive.complete.condition', 'Required condition (optional)')}
        hint={translate(
          'fork.loops.adaptive.complete.conditionHint',
          'A second agent judges whether this is true after each iteration.'
        )}
        value={draft.judgedCondition}
        onChange={(judgedCondition) => update({ judgedCondition })}
      />
      {hostJudgesRubrics || draft.rubric.kind !== 'none' ? (
        <RubricCriteriaFields
          rubric={draft.rubric}
          error={errors.has('rubric')}
          problem={rubricProblem}
          idPrefix={idPrefix}
          onChange={(rubric) => update({ rubric })}
        />
      ) : (
        <UnavailableSettingRow
          label={translate('fork.loops.adaptive.rubric.title', 'Rubric')}
          reason={translate(
            'fork.loops.adaptive.rubric.hostTooOld',
            "This host's Quirky version can't judge a rubric. Update Quirky on the host."
          )}
        />
      )}
    </div>
  )
}
