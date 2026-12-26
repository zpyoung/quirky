import { translate } from '@/i18n/i18n'
import { CheckboxField, SelectField, TextField } from '../LoopLabeledFields'
import type { AdaptiveDraft } from './adaptive-draft-state'
import { tradeoffSetupProblemText } from './adaptive-host-support'
import type { GoalFieldsProps } from './MetricGoalFields'
import { recoveryChoiceOf, type RecoveryChoice } from './recovery-choice'
import { UnavailableSettingRow } from './UnavailableSettingRow'

export type RecoveryFieldsProps = {
  /** Whether the host can keep results and go back to one. */
  hostRestores: boolean
  hostAsksBeforeReset: boolean
  isFolderWorkspace: boolean
  /** Whether the loop follows advice that can end its session. */
  adviceCanReset: boolean
}

/** A schedule that starts new sessions isn't work that is stuck, so nothing asks about it. */
function canStartFresh({ agents }: AdaptiveDraft, adviceCanReset: boolean): boolean {
  return adviceCanReset || agents === null || agents.exploration !== 'keep-going'
}

function choiceText(choice: RecoveryChoice): string {
  switch (choice) {
    case 'off':
      return translate('fork.loops.adaptive.recovery.off', 'Never')
    case 'ask':
      return translate('fork.loops.adaptive.recovery.ask', 'Ask me first')
    case 'automatic':
      return translate('fork.loops.adaptive.recovery.automatic', 'Go back without asking')
  }
}

function ResetApprovalField({
  draft,
  update,
  idPrefix,
  hostAsksBeforeReset
}: Pick<GoalFieldsProps, 'draft' | 'update' | 'idPrefix'> &
  Pick<RecoveryFieldsProps, 'hostAsksBeforeReset'>): React.JSX.Element {
  const label = translate(
    'fork.loops.adaptive.recovery.askBeforeReset',
    'Ask me before a fresh session'
  )
  return hostAsksBeforeReset ? (
    <div className="space-y-1">
      <CheckboxField
        id={`${idPrefix}-ask-before-reset`}
        label={label}
        checked={draft.asksBeforeReset}
        onChange={(asksBeforeReset) => update({ asksBeforeReset })}
      />
      <p className="text-xs text-muted-foreground">
        {translate(
          'fork.loops.adaptive.recovery.askBeforeResetHint',
          'The loop pauses before it ends a session that is stuck.'
        )}
      </p>
    </div>
  ) : (
    <UnavailableSettingRow
      label={label}
      reason={translate(
        'fork.loops.adaptive.recovery.resetHostTooOld',
        "This host's Quirky version can't ask before a fresh session. Update Quirky on the host."
      )}
    />
  )
}

function RestoreFields({
  draft,
  errors,
  update,
  idPrefix,
  isFolderWorkspace
}: GoalFieldsProps & Pick<RecoveryFieldsProps, 'isFolderWorkspace'>): React.JSX.Element {
  if (draft.recovery === null) {
    return (
      <p className="text-xs text-muted-foreground">
        {translate(
          'fork.loops.adaptive.recovery.unreadable',
          "This version of Quirky can't show when this loop goes back to an earlier result. Edit that in a newer Quirky. Saving here leaves it as it is."
        )}
      </p>
    )
  }
  const comparesResults = draft.goal === 'improve' && draft.tradeoffs.length > 0
  const choice = recoveryChoiceOf(draft.recovery, comparesResults)
  const choices: RecoveryChoice[] = comparesResults
    ? ['ask', 'automatic']
    : ['off', 'ask', 'automatic']
  return (
    <>
      <SelectField
        label={translate('fork.loops.adaptive.advanced.recovery', 'Go back to an earlier result')}
        hint={translate(
          'fork.loops.adaptive.recovery.hint',
          'When iterations end worse than the best result.'
        )}
        value={choice}
        options={choices.map((value) => ({ value, label: choiceText(value) }))}
        onChange={(next) => update({ recovery: choices.find((value) => value === next) ?? choice })}
      />
      {choice === 'off' ? null : (
        <>
          <TextField
            inputMode="numeric"
            id={`${idPrefix}-worse-iterations`}
            label={translate(
              'fork.loops.adaptive.recovery.worseIterations',
              'Worse iterations allowed in a row'
            )}
            value={draft.worseIterations}
            error={
              errors.has('worseIterations')
                ? translate(
                    'fork.loops.adaptive.error.worseIterations',
                    'Enter a whole number from 0 to 100.'
                  )
                : undefined
            }
            onChange={(worseIterations) => update({ worseIterations })}
          />
          {isFolderWorkspace && !comparesResults ? (
            <>
              <TextField
                rows={2}
                id={`${idPrefix}-recovery-outputs`}
                label={translate('fork.loops.adaptive.tradeoffs.outputs', 'Files to keep')}
                hint={translate(
                  'fork.loops.adaptive.tradeoffs.outputsHint',
                  'One path per line. A folder has no history, so only these can be restored.'
                )}
                value={draft.keepOutputs}
                error={
                  errors.has('keepOutputs')
                    ? translate(
                        'fork.loops.adaptive.tradeoffs.outputsError',
                        'Name each file by its path inside the workspace.'
                      )
                    : undefined
                }
                onChange={(keepOutputs) => update({ keepOutputs })}
              />
              {draft.keepOutputs.trim() === '' ? (
                <p role="status" className="text-xs text-status-warning-foreground">
                  {tradeoffSetupProblemText('folder-needs-outputs')}
                </p>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </>
  )
}

export function RecoveryFields({
  hostRestores,
  hostAsksBeforeReset,
  isFolderWorkspace,
  adviceCanReset,
  ...fields
}: GoalFieldsProps & RecoveryFieldsProps): React.JSX.Element {
  return (
    <>
      {hostRestores ? (
        <RestoreFields {...fields} isFolderWorkspace={isFolderWorkspace} />
      ) : (
        <UnavailableSettingRow
          label={translate('fork.loops.adaptive.advanced.recovery', 'Go back to an earlier result')}
          reason={translate(
            'fork.loops.adaptive.recovery.hostTooOld',
            "This host's Quirky version can't go back to an earlier result. Update Quirky on the host."
          )}
        />
      )}
      {canStartFresh(fields.draft, adviceCanReset) ? (
        <ResetApprovalField {...fields} hostAsksBeforeReset={hostAsksBeforeReset} />
      ) : null}
    </>
  )
}
