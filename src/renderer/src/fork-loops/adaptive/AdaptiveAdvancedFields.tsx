import { translate } from '@/i18n/i18n'
import { TextField } from '../LoopSetupAdvancedFields'
import { AgentPlanFields, type AgentPlanContext } from './AgentPlanFields'
import type { GoalFieldsProps } from './MetricGoalFields'
import { TradeoffFields } from './TradeoffFields'
import { UnavailableSettingRow } from './UnavailableSettingRow'

export function AdaptiveAdvancedFields({
  hostHasBudget,
  hostComparesResults,
  isFolderWorkspace,
  tradeoffProblem,
  showCost,
  hasCheckpoints = false,
  agentPlan,
  ...fields
}: GoalFieldsProps & {
  hostHasBudget: boolean
  hostComparesResults: boolean
  isFolderWorkspace: boolean
  tradeoffProblem: string | null
  showCost: boolean
  /** The loop already has a policy for restoring files. */
  hasCheckpoints?: boolean
  agentPlan: AgentPlanContext
}): React.JSX.Element {
  const { draft, errors, update, idPrefix } = fields
  const { agents } = draft
  const comparesResults = draft.goal === 'improve' && draft.tradeoffs.length > 0
  const measuresNumber = draft.goal !== 'complete'
  const aboveZero = translate('fork.loops.adaptive.error.aboveZero', 'Enter a number above 0.')
  const reserveLabel = translate(
    'fork.loops.adaptive.advanced.finalCheck',
    'Keep back for the final check'
  )
  return (
    <div className="space-y-4 pt-2">
      {measuresNumber ? (
        <>
          <TextField
            id={`${idPrefix}-metric-field`}
            label={translate('fork.loops.adaptive.advanced.field', 'JSON field (optional)')}
            hint={translate(
              'fork.loops.adaptive.advanced.fieldHint',
              'If the command prints JSON, the dotted path of the number, such as latency.p95.'
            )}
            value={draft.metricField}
            onChange={(metricField) => update({ metricField })}
          />
          <TextField
            inputMode="numeric"
            id={`${idPrefix}-confirm-readings`}
            label={translate(
              'fork.loops.adaptive.advanced.confirmReadings',
              'Readings that must agree'
            )}
            hint={translate(
              'fork.loops.adaptive.advanced.confirmReadingsHint',
              'Before Quirky believes a change. Leave empty for 2.'
            )}
            value={draft.confirmReadings}
            error={
              errors.has('confirmReadings')
                ? translate(
                    'fork.loops.adaptive.error.confirmReadings',
                    'Enter a whole number from 1 to 10.'
                  )
                : undefined
            }
            onChange={(confirmReadings) => update({ confirmReadings })}
          />
        </>
      ) : null}
      {draft.goal === 'improve' ? (
        <TradeoffFields
          {...fields}
          hostComparesResults={hostComparesResults}
          isFolderWorkspace={isFolderWorkspace}
          problem={tradeoffProblem}
        />
      ) : null}
      {draft.goal === 'maintain' ? (
        <TextField
          inputMode="numeric"
          id={`${idPrefix}-recovery-samples`}
          label={translate(
            'fork.loops.adaptive.advanced.recoverySamples',
            'Healthy samples before a repair ends'
          )}
          value={draft.recoverySamples}
          error={
            errors.has('recoverySamples')
              ? translate(
                  'fork.loops.adaptive.error.recoverySamples',
                  'Enter a whole number from 1 to 100.'
                )
              : undefined
          }
          onChange={(recoverySamples) => update({ recoverySamples })}
        />
      ) : null}
      {hostHasBudget ? (
        <fieldset aria-label={reserveLabel} className="space-y-2">
          <p className="text-sm font-medium">{reserveLabel}</p>
          <p className="text-xs text-muted-foreground">
            {translate(
              'fork.loops.adaptive.advanced.finalCheckHint',
              'Taken from the limits you set, so the last work can still be measured.'
            )}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <TextField
              inputMode="decimal"
              id={`${idPrefix}-final-minutes`}
              label={translate('fork.loops.adaptive.advanced.finalMinutes', 'Minutes')}
              value={draft.finalCheckMinutes}
              error={errors.has('finalCheckMinutes') ? aboveZero : undefined}
              onChange={(finalCheckMinutes) => update({ finalCheckMinutes })}
            />
            {showCost ? (
              <TextField
                inputMode="decimal"
                id={`${idPrefix}-final-cost`}
                label={translate('fork.loops.adaptive.advanced.finalCost', 'Cost (USD)')}
                value={draft.finalCheckCostUsd}
                error={errors.has('finalCheckCostUsd') ? aboveZero : undefined}
                onChange={(finalCheckCostUsd) => update({ finalCheckCostUsd })}
              />
            ) : null}
          </div>
        </fieldset>
      ) : (
        <UnavailableSettingRow
          label={reserveLabel}
          reason={translate(
            'fork.loops.adaptive.advanced.budgetHostTooOld',
            "This host's Quirky version can't keep part of a limit back. Update Quirky on the host."
          )}
        />
      )}
      {agents ? (
        <AgentPlanFields
          {...agentPlan}
          draft={agents}
          errors={errors}
          update={(patch) => update({ agents: { ...agents, ...patch } })}
          idPrefix={idPrefix}
          isFolderWorkspace={isFolderWorkspace}
        />
      ) : (
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.agents.unreadable',
            "This version of Quirky can't show this loop's agent settings. Edit them in a newer Quirky. Saving here leaves them as they are."
          )}
        </p>
      )}
      {comparesResults || hasCheckpoints ? null : (
        <UnavailableSettingRow
          label={translate('fork.loops.adaptive.advanced.recovery', 'Restore files or start over')}
          reason={translate(
            'fork.loops.adaptive.advanced.recoveryReason',
            "Not available yet. A loop you set up here won't go back to an earlier result."
          )}
        />
      )}
    </div>
  )
}
