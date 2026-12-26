import { useId } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import AgentLaunchPicker from '@/components/agent/AgentLaunchPicker'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { translate } from '@/i18n/i18n'
import type { AgentLaunchOverrides } from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import { RACE_WORKERS_MAX, RACE_WORKERS_MIN } from '../../../../shared/fork-loops/loop-race-config'
import { raceSettingsRefusal } from '../../../../shared/fork-loops/loop-race-eligibility'
import type { LoopConfig } from '../../../../shared/fork-loops/loop-types'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { CheckboxField, SelectField, TextField } from '../LoopLabeledFields'
import type { AdaptiveFieldError } from './adaptive-draft-state'
import {
  DEFAULT_MAX_RACES,
  enableRaceDraft,
  newRaceApproach,
  raceOrders,
  withApproaches,
  type RaceApproachDraft,
  type RaceDraft,
  type RaceOrder
} from './race-draft'
import { RaceBudgetLine } from './RaceBudgetLine'
import { raceRefusalMessage } from './race-refusal-text'
import { UnavailableSettingRow } from './UnavailableSettingRow'
import { LIST_ADD_FOCUS, LIST_ROW_FOCUS, useListFocus } from './use-list-focus'

/** What a race would need to know about the loop it belongs to. */
export type RaceFieldsLoop = {
  worktreeId: string
  /** Where the agents are looked for; left out, it follows the workspace. */
  target?: AgentDetectionTarget
  agent: TuiAgent | null
  overrides?: AgentLaunchOverrides
  /** Why no loop here can race; null when nothing says so. */
  unavailable: string | null
  /** The settings as they would be saved; null while a field is wrong. */
  config: Pick<LoopConfig, 'adaptive' | 'budget' | 'caps' | 'race'> | null
}

function effortOf(overrides: AgentLaunchOverrides | undefined): string | null {
  const effort = overrides?.optionValues?.effort
  return typeof effort === 'string' && effort !== '' ? effort : null
}

function orderLabel(order: RaceOrder): string {
  switch (order) {
    case 'independent':
      return translate('fork.loops.adaptive.races.order.independent', 'Independent')
    case 'best-so-far':
      return translate('fork.loops.adaptive.races.order.bestSoFar', 'Build on the best so far')
    case 'one-at-a-time':
      return translate('fork.loops.adaptive.races.order.oneAtATime', 'One at a time')
  }
}

function WorkerRow({
  worker,
  position,
  idPrefix,
  loop,
  onChange,
  onRemove
}: {
  worker: RaceApproachDraft
  position: number
  idPrefix: string
  loop: RaceFieldsLoop
  onChange: (patch: Partial<RaceApproachDraft>) => void
  /** Null while no fewer workers would make a race. */
  onRemove: (() => void) | null
}): React.JSX.Element {
  const { agent, effort, hint, key, model } = worker
  const heading = translate('fork.loops.adaptive.races.worker', 'Worker {{n}}', { n: position })
  return (
    <fieldset aria-label={heading} className="space-y-3 rounded-md border border-border p-3">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <span className="text-xs font-medium">{heading}</span>
        {onRemove ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={translate('fork.loops.adaptive.races.removeWorker', 'Remove worker {{n}}', {
              n: position
            })}
            onClick={onRemove}
          >
            <Trash2 />
          </Button>
        ) : null}
      </div>
      <div {...LIST_ROW_FOCUS}>
        <AgentLaunchPicker
          {...(loop.target ? { target: loop.target } : {})}
          worktreeId={loop.worktreeId}
          value={{
            agent,
            overrides: {
              ...(model === null ? {} : { model }),
              ...(effort === null ? {} : { optionValues: { effort } })
            }
          }}
          ariaLabel={translate('fork.loops.adaptive.races.workerAgent', 'Agent for worker {{n}}', {
            n: position
          })}
          onValueChange={({ agent: next, overrides }) => {
            if (isTuiAgent(next)) {
              onChange({
                agent: next,
                model: overrides?.model ?? null,
                effort: effortOf(overrides)
              })
            }
          }}
          allowBlankTerminal={false}
          builtInEnginesOnly
          hideMode
          triggerClassName="h-9 w-full min-w-0"
        />
      </div>
      <TextField
        id={`${idPrefix}-race-hint-${key}`}
        label={translate('fork.loops.adaptive.races.hint', 'Approach to try (optional)')}
        value={hint}
        onChange={(next) => onChange({ hint: next })}
      />
    </fieldset>
  )
}

/** Whether this loop may have several agents compete, and with what. Off until a person turns it on. */
export function RaceFields({
  draft,
  errors,
  update,
  idPrefix,
  showCost,
  loop
}: {
  draft: RaceDraft
  errors: ReadonlySet<AdaptiveFieldError>
  update: (race: RaceDraft) => void
  idPrefix: string
  showCost: boolean
  loop: RaceFieldsLoop
}): React.JSX.Element {
  const id = useId()
  const { ref, keepAt } = useListFocus()
  const title = translate('fork.loops.adaptive.races.title', 'Competing approaches')
  const { agent, config, overrides, unavailable } = loop
  if (unavailable !== null && !draft.enabled) {
    return <UnavailableSettingRow label={title} reason={unavailable} />
  }
  const { approaches, order } = draft
  const change = (patch: Partial<RaceDraft>): void => update({ ...draft, ...patch })
  const main = agent && { agent, model: overrides?.model ?? null, effort: effortOf(overrides) }
  /** `focusRow` is where the focus goes if the button that did this is gone afterwards. */
  const setWorkers = (next: RaceApproachDraft[], focusRow: number): void => {
    keepAt(focusRow)
    update(withApproaches(draft, next))
  }
  const refusal = config?.race ? raceSettingsRefusal(config) : null
  const problem = unavailable ?? (refusal && raceRefusalMessage(refusal))
  const minutesError = translate(
    'fork.loops.adaptive.races.error.minutes',
    'Enter at least 1 minute.'
  )
  return (
    <section ref={ref} aria-label={title} className="space-y-3">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={id}>{title}</Label>
          <Switch
            id={id}
            aria-describedby={`${id}-hint`}
            checked={draft.enabled}
            disabled={!draft.enabled && main === null}
            onCheckedChange={(enabled) =>
              update(enabled && main ? enableRaceDraft(draft, main) : { ...draft, enabled: false })
            }
          />
        </div>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.races.description',
            'Several agents work on the same goal at once, each in its own copy of the workspace. Quirky checks every result itself and applies one at most.'
          )}
        </p>
      </div>
      {draft.enabled && draft.isUnreadable ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.races.unreadable',
            "These settings come from a newer Quirky, which this version can't show. Saving here leaves them as they are."
          )}
        </p>
      ) : null}
      {draft.enabled && !draft.isUnreadable ? (
        <>
          {approaches.map((worker, index) => (
            <WorkerRow
              key={worker.key}
              worker={worker}
              position={index + 1}
              idPrefix={idPrefix}
              loop={loop}
              onChange={(patch) =>
                change({
                  approaches: approaches.map((entry) =>
                    entry.key === worker.key ? { ...entry, ...patch } : entry
                  )
                })
              }
              onRemove={
                approaches.length > RACE_WORKERS_MIN
                  ? () =>
                      setWorkers(
                        approaches.filter(({ key }) => key !== worker.key),
                        index
                      )
                  : null
              }
            />
          ))}
          {errors.has('raceWorkers') ? (
            <p className="text-xs text-destructive">
              {translate(
                'fork.loops.adaptive.races.error.workers',
                'Choose 2 to 4 workers, each with an agent.'
              )}
            </p>
          ) : null}
          {errors.has('raceHint') ? (
            <p className="text-xs text-destructive">
              {translate(
                'fork.loops.adaptive.races.error.hint',
                'Keep each approach under 400 characters.'
              )}
            </p>
          ) : null}
          {approaches.length < RACE_WORKERS_MAX && main ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              {...LIST_ADD_FOCUS}
              onClick={() => setWorkers([...approaches, newRaceApproach(main)], approaches.length)}
            >
              <Plus />
              {translate('fork.loops.adaptive.races.addWorker', 'Add a worker')}
            </Button>
          ) : null}
          <SelectField
            label={translate('fork.loops.adaptive.races.order.title', 'How they work')}
            hint={
              order === 'independent'
                ? undefined
                : translate(
                    'fork.loops.adaptive.races.order.hint',
                    "Later workers start from the best checked files. They never see each other's messages."
                  )
            }
            value={order}
            options={raceOrders(approaches.length).map((value) => ({
              value,
              label: orderLabel(value)
            }))}
            onChange={(value) =>
              change({
                order: raceOrders(approaches.length).find((entry) => entry === value) ?? order
              })
            }
          />
          <div className="grid grid-cols-2 gap-3">
            <TextField
              inputMode="decimal"
              id={`${idPrefix}-race-worker-minutes`}
              label={translate('fork.loops.adaptive.races.workerMinutes', 'Minutes per worker')}
              value={draft.workerMinutes}
              error={errors.has('raceWorkerMinutes') ? minutesError : undefined}
              onChange={(workerMinutes) => change({ workerMinutes })}
            />
            <TextField
              inputMode="decimal"
              id={`${idPrefix}-race-wall-minutes`}
              label={translate('fork.loops.adaptive.races.wallMinutes', 'Minutes for the race')}
              value={draft.wallMinutes}
              error={errors.has('raceWallMinutes') ? minutesError : undefined}
              onChange={(wallMinutes) => change({ wallMinutes })}
            />
            {showCost ? (
              <TextField
                inputMode="decimal"
                id={`${idPrefix}-race-worker-cost`}
                label={translate('fork.loops.adaptive.races.workerCost', 'Cost per worker (USD)')}
                value={draft.workerCostUsd}
                error={
                  errors.has('raceWorkerCost')
                    ? translate('fork.loops.adaptive.error.aboveZero', 'Enter a number above 0.')
                    : undefined
                }
                onChange={(workerCostUsd) => change({ workerCostUsd })}
              />
            ) : null}
          </div>
          <CheckboxField
            id={`${idPrefix}-race-on-stall`}
            label={translate(
              'fork.loops.adaptive.races.onStall',
              'Try competing approaches when progress stalls'
            )}
            checked={draft.onStall}
            // its limit is hidden without it, where a wrong one could not be corrected
            onChange={(onStall) =>
              change({ onStall, ...(onStall ? {} : { maxRaces: DEFAULT_MAX_RACES }) })
            }
          />
          {draft.onStall ? (
            <TextField
              inputMode="numeric"
              id={`${idPrefix}-race-max`}
              label={translate(
                'fork.loops.adaptive.races.maxRaces',
                'Races before a stall pauses the loop'
              )}
              value={draft.maxRaces}
              error={
                errors.has('raceMaxRaces')
                  ? translate(
                      'fork.loops.adaptive.error.confirmReadings',
                      'Enter a whole number from 1 to 10.'
                    )
                  : undefined
              }
              onChange={(maxRaces) => change({ maxRaces })}
            />
          ) : null}
          <div className="space-y-1">
            <CheckboxField
              id={`${idPrefix}-race-files-only`}
              label={translate(
                'fork.loops.adaptive.races.filesOnly',
                'This work only changes files'
              )}
              checked={draft.filesOnly}
              onChange={(filesOnly) => change({ filesOnly })}
            />
            <p className="text-xs text-muted-foreground">
              {translate(
                'fork.loops.adaptive.races.filesOnlyHint',
                "A copy keeps files apart. It can't undo a deployment, a message or a change to a shared service, so don't race work that does those things."
              )}
            </p>
            {errors.has('raceFilesOnly') ? (
              <p className="text-xs text-destructive">
                {translate(
                  'fork.loops.adaptive.races.error.filesOnly',
                  'Confirm this, or turn competing approaches off.'
                )}
              </p>
            ) : null}
          </div>
          <RaceBudgetLine config={config} />
        </>
      ) : null}
      {draft.enabled && problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}
    </section>
  )
}
