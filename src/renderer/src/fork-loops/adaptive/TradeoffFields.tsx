import { useId } from 'react'
import { ArrowUp, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import { createBrowserUuid } from '@/lib/browser-uuid'
import {
  OBJECTIVE_METRIC_ID,
  TRADEOFF_METRIC_LIMIT
} from '../../../../shared/fork-loops/adaptive-objective'
import { SelectField, TextField } from '../LoopSetupAdvancedFields'
import type { TradeoffDraft } from './adaptive-draft-state'
import { resultsTooOldText } from './loop-result-text'
import type { GoalFieldsProps } from './MetricGoalFields'
import { UnavailableSettingRow } from './UnavailableSettingRow'

function numberName({ name, command }: TradeoffDraft, position: number): string {
  return (
    name.trim() ||
    command.trim() ||
    translate('fork.loops.adaptive.tradeoffs.number', 'Number {{n}}', { n: position })
  )
}

function TradeoffRow({
  row,
  position,
  idPrefix,
  onChange,
  onRemove
}: {
  row: TradeoffDraft
  position: number
  idPrefix: string
  onChange: (patch: Partial<TradeoffDraft>) => void
  onRemove: () => void
}): React.JSX.Element {
  const id = `${idPrefix}-tradeoff-${row.key}`
  const heading = translate('fork.loops.adaptive.tradeoffs.number', 'Number {{n}}', { n: position })
  return (
    <fieldset aria-label={heading} className="space-y-3 rounded-md border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium">{heading}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={translate('fork.loops.adaptive.tradeoffs.remove', 'Remove {{name}}', {
            name: numberName(row, position)
          })}
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
      </div>
      <TextField
        id={`${id}-name`}
        label={translate('fork.loops.adaptive.tradeoffs.name', 'Name')}
        value={row.name}
        onChange={(name) => onChange({ name })}
      />
      <TextField
        id={`${id}-command`}
        label={translate('fork.loops.adaptive.metric.command', 'Command that prints the number')}
        value={row.command}
        onChange={(command) => onChange({ command })}
      />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          id={`${id}-unit`}
          label={translate('fork.loops.adaptive.metric.unit', 'Unit')}
          value={row.unit}
          onChange={(unit) => onChange({ unit })}
        />
        <SelectField
          label={translate('fork.loops.adaptive.improve.better', 'Better when')}
          value={row.better}
          options={[
            { value: 'lower', label: translate('fork.loops.adaptive.improve.lower', 'Lower') },
            { value: 'higher', label: translate('fork.loops.adaptive.improve.higher', 'Higher') }
          ]}
          onChange={(value) => onChange({ better: value === 'higher' ? 'higher' : 'lower' })}
        />
        <TextField
          inputMode="decimal"
          id={`${id}-minimum-change`}
          label={translate(
            'fork.loops.adaptive.improve.minimumChange',
            'Smallest change that counts'
          )}
          value={row.minimumChange}
          onChange={(minimumChange) => onChange({ minimumChange })}
        />
        <TextField
          inputMode="decimal"
          id={`${id}-limit`}
          label={
            row.better === 'higher'
              ? translate('fork.loops.adaptive.tradeoffs.limitHigher', 'At least (optional)')
              : translate('fork.loops.adaptive.tradeoffs.limitLower', 'At most (optional)')
          }
          value={row.limit}
          onChange={(limit) => onChange({ limit })}
        />
      </div>
    </fieldset>
  )
}

/** Whether the loop may pick a result on its own, and by what. */
function ResultOrderField({
  rows,
  order,
  goalName,
  onChange
}: {
  rows: readonly TradeoffDraft[]
  order: readonly string[] | null
  goalName: string
  onChange: (order: string[] | null) => void
}): React.JSX.Element {
  const id = useId()
  const label = translate('fork.loops.adaptive.tradeoffs.order', 'Most important first')
  const nameOf = (key: string): string => {
    const index = rows.findIndex((row) => row.key === key)
    return index === -1 ? goalName : numberName(rows[index], index + 1)
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={id}>
          {translate('fork.loops.adaptive.tradeoffs.pick', 'Pick a result for me')}
        </Label>
        <Switch
          id={id}
          aria-describedby={`${id}-hint`}
          checked={order !== null}
          onCheckedChange={(checked) =>
            onChange(checked ? [OBJECTIVE_METRIC_ID, ...rows.map(({ key }) => key)] : null)
          }
        />
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {translate(
          'fork.loops.adaptive.tradeoffs.pickHint',
          'Off means Quirky asks when results trade one number for another.'
        )}
      </p>
      {order === null ? null : (
        <>
          <p className="text-xs font-medium">{label}</p>
          <ol aria-label={label} className="space-y-1">
            {order.map((key, index) => (
              <li key={key} className="flex min-h-6 items-center justify-between gap-2 text-xs">
                <span className="min-w-0 truncate">{`${index + 1}. ${nameOf(key)}`}</span>
                {index === 0 ? null : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={translate(
                      'fork.loops.adaptive.tradeoffs.moveUp',
                      'Move {{name}} up',
                      { name: nameOf(key) }
                    )}
                    onClick={() =>
                      onChange([
                        ...order.slice(0, index - 1),
                        key,
                        order[index - 1],
                        ...order.slice(index + 1)
                      ])
                    }
                  >
                    <ArrowUp />
                  </Button>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  )
}

/** Other numbers an Improve goal measures, so results can be compared on more than one. */
export function TradeoffFields({
  draft,
  errors,
  update,
  idPrefix,
  hostComparesResults,
  isFolderWorkspace,
  problem
}: GoalFieldsProps & {
  hostComparesResults: boolean
  isFolderWorkspace: boolean
  problem: string | null
}): React.JSX.Element {
  const title = translate('fork.loops.adaptive.tradeoffs.title', 'Also compare')
  const { tradeoffs: rows, resultOrder } = draft
  if (!hostComparesResults && rows.length === 0) {
    return <UnavailableSettingRow label={title} reason={resultsTooOldText()} />
  }
  const add = (): void => {
    const key = createBrowserUuid()
    update({
      tradeoffs: [
        ...rows,
        { key, name: '', command: '', unit: '', better: 'lower', minimumChange: '', limit: '' }
      ],
      resultOrder: resultOrder && [...resultOrder, key]
    })
  }
  const remove = (key: string): void => {
    const order = resultOrder?.filter((entry) => entry !== key) ?? []
    const left = rows.filter((row) => row.key !== key)
    update({
      tradeoffs: left,
      resultOrder: left.length > 0 && order.length > 0 ? order : null
    })
  }
  return (
    <section aria-label={title} className="space-y-3">
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{title}</h4>
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.tradeoffs.hint',
            'Other numbers that matter. Quirky keeps every result that does best on some mix of them.'
          )}
        </p>
      </div>
      {rows.map((row, index) => (
        <TradeoffRow
          key={row.key}
          row={row}
          position={index + 1}
          idPrefix={idPrefix}
          onChange={(patch) =>
            update({
              tradeoffs: rows.map((entry) =>
                entry.key === row.key ? { ...entry, ...patch } : entry
              )
            })
          }
          onRemove={() => remove(row.key)}
        />
      ))}
      {errors.has('tradeoffs') ? (
        <p className="text-xs text-destructive">
          {translate(
            'fork.loops.adaptive.tradeoffs.incomplete',
            'Each number needs a command, a unit and a smallest change above 0.'
          )}
        </p>
      ) : null}
      {rows.length < TRADEOFF_METRIC_LIMIT ? (
        <Button type="button" variant="outline" size="sm" onClick={add}>
          <Plus />
          {translate('fork.loops.adaptive.tradeoffs.add', 'Add a number')}
        </Button>
      ) : null}
      {rows.length === 0 ? null : (
        <>
          <ResultOrderField
            rows={rows}
            order={resultOrder}
            goalName={
              draft.metricCommand.trim() ||
              translate('fork.loops.adaptive.tradeoffs.goalNumber', "The goal's own number")
            }
            onChange={(order) => update({ resultOrder: order })}
          />
          {isFolderWorkspace ? (
            <TextField
              id={`${idPrefix}-keep-outputs`}
              rows={2}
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
          ) : null}
        </>
      )}
      {problem === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </section>
  )
}
