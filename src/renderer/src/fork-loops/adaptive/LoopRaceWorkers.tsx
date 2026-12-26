import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { getAgentLabel } from '@/lib/agent-catalog'
import { translate } from '@/i18n/i18n'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import { MICROS_PER_DOLLAR } from '../../../../shared/fork-loops/loop-budget-terms'
import {
  mayRunAgent,
  offeredResults,
  type LoopRaceView,
  type RaceWorkerView
} from '../../../../shared/fork-loops/loop-race'
import { formatDollars } from '../../../../shared/fork-loops/loop-dollars'
import { formatLoopDuration } from '../loop-duration-text'
import { operationCostText } from './loop-money-text'
import { reasonText } from './loop-result-text'
import { brokenRules, isOfGoal, raceChanges, type RaceMetricChange } from './race-measurements'
import {
  raceValueText,
  relationText,
  workerName,
  workerReasonText,
  workerStateText
} from './race-text'

export type RaceResultActions = {
  busy: boolean
  /** Null when this race can't apply a result, or not any more. */
  onApply: ((worker: RaceWorkerView, checkpoint: number) => void) | null
  /** Why nothing can be applied now; null when it can. */
  applyBlocked: string | null
  /** Null until the race has ended. */
  onExport: ((checkpoint: number) => void) | null
}

type AgentChoice = Pick<RaceWorkerView['asked'], 'agent' | 'model' | 'effort'>

function agentText({ agent, model, effort }: AgentChoice): string {
  return [getAgentLabel(agent), model, effort].filter((part) => part !== null).join(' · ')
}

/** Whether something else ran than was asked for; what nobody named or saw is no difference. */
function ranAnother(asked: AgentChoice, ran: AgentChoice): boolean {
  const differs = (a: string | null, b: string | null) => a !== null && b !== null && a !== b
  return (
    asked.agent !== ran.agent ||
    differs(asked.model, ran.model) ||
    differs(asked.effort, ran.effort)
  )
}

export function RaceChangeList({
  changes
}: {
  changes: readonly RaceMetricChange[]
}): React.JSX.Element {
  return (
    <dl className="space-y-1">
      {changes.map(({ id, name, unit, from, to, relation }) => (
        <div key={id} className="flex items-baseline justify-between gap-3">
          <dt className="min-w-0 break-words text-muted-foreground">{name}</dt>
          <dd className="text-right tabular-nums">
            {translate('fork.loops.adaptive.races.change', '{{from}} → {{to}} · {{relation}}', {
              from: raceValueText(from, unit),
              to: raceValueText(to, unit),
              relation: relationText(relation)
            })}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function startedFromText(race: LoopRaceView, parent: number): string {
  const source = race.workers.find(({ candidate }) => candidate === parent)
  return source && parent !== race.start?.checkpoint
    ? translate('fork.loops.adaptive.races.fromWorker', 'Started from the result of worker {{n}}', {
        n: source.lane
      })
    : translate('fork.loops.adaptive.races.fromStart', "Started from the loop's files")
}

/** Null while there is nothing to say yet: no turn was sent, or its usage is still to come. */
function costText({ cost, ran, state }: RaceWorkerView): string | null {
  if (cost.quality === 'none' && (ran === null || state === 'sent' || state === 'stopping')) {
    return null
  }
  // a floor of nothing says only that nobody measured it
  const isFloorOfNothing = cost.usd === 0 && cost.quality === 'partial'
  return cost.usd === null ||
    isFloorOfNothing ||
    cost.quality === 'unavailable' ||
    cost.quality === 'none'
    ? translate('fork.loops.adaptive.races.costUnknown', 'Cost not measured')
    : translate('fork.loops.adaptive.races.cost', 'Cost: {{amount}}', {
        amount: operationCostText({
          costMicros: cost.usd * MICROS_PER_DOLLAR,
          quality: cost.quality
        })
      })
}

function usedText(worker: RaceWorkerView): string[] {
  const { activeMs, cost } = worker
  const spent = costText(worker)
  return [
    ...(activeMs === null
      ? []
      : [
          translate('fork.loops.adaptive.races.time', 'Time: {{time}}', {
            time: formatLoopDuration(activeMs)
          })
        ]),
    ...(spent === null ? [] : [spent]),
    ...(mayRunAgent(worker) && cost.heldUsd
      ? [
          translate('fork.loops.adaptive.races.held', '{{amount}} held', {
            amount: formatDollars(cost.heldUsd)
          })
        ]
      : [])
  ]
}

/** What the state leaves out. The host says why something failed, in its own words. */
function workerNotes(
  worker: RaceWorkerView,
  adaptive: AdaptiveLoopConfig,
  isCurrentGoal: boolean
): string[] {
  const { asked, measured, ran, reason, standing, state } = worker
  const saysAll = state === 'unchanged' || state === 'duplicate' || state === 'unknown-end'
  const broken = measured && isCurrentGoal ? brokenRules(adaptive, measured) : []
  return [
    ...(reason === null || saysAll ? [] : [workerReasonText(reason)]),
    ...broken.map(({ id, status }) =>
      reasonText(
        {
          code: status === 'failed' ? 'constraint_failed' : 'constraint_unknown',
          subject: `check:${id}`
        },
        adaptive
      )
    ),
    ...(standing === 'infeasible' &&
    broken.length === 0 &&
    !measured?.doubts.includes('protected-paths')
      ? [
          translate(
            'fork.loops.adaptive.races.ruledOut',
            "It misses a limit of the goal, so it can't be used."
          )
        ]
      : []),
    ...(standing === 'dominated'
      ? [translate('fork.loops.adaptive.races.outdone', 'Another result or the start is better.')]
      : []),
    ...(ran && ranAnother(asked, ran)
      ? [
          translate('fork.loops.adaptive.races.ranInstead', 'Ran {{agent}}', {
            agent: agentText(ran)
          })
        ]
      : [])
  ]
}

function WorkerItem({
  worker,
  race,
  adaptive,
  isCurrentGoal,
  actions
}: {
  worker: RaceWorkerView
  race: LoopRaceView
  adaptive: AdaptiveLoopConfig
  isCurrentGoal: boolean
  actions: RaceResultActions
}): React.JSX.Element {
  const { asked, candidate, lane, measured, parent, ran } = worker
  const { busy, onApply, applyBlocked, onExport } = actions
  const isPicked = candidate !== null && candidate === race.selected
  const canApply = onApply !== null && offeredResults(race).some((offered) => offered === candidate)
  const canExport =
    onExport !== null &&
    race.saved.some((saved) => saved === candidate) &&
    !(isPicked && race.state === 'applied')
  const notes = workerNotes(worker, adaptive, isCurrentGoal)
  const start = race.start?.measured
  const used = usedText(worker)
  return (
    <li
      aria-label={workerName(lane)}
      className="space-y-2 rounded-md border border-border p-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium">{workerName(lane)}</span>
        {isPicked ? (
          <Badge variant="default">
            {race.state === 'applied'
              ? translate('fork.loops.adaptive.races.badge.applied', 'Applied')
              : translate('fork.loops.adaptive.races.badge.best', 'Best')}
          </Badge>
        ) : null}
        <span>{workerStateText(worker)}</span>
      </div>
      <div className="space-y-0.5 text-muted-foreground">
        <p className="break-words">
          {agentText({
            agent: asked.agent,
            model: asked.model ?? ran?.model ?? null,
            effort: asked.effort ?? ran?.effort ?? null
          })}
        </p>
        {asked.hint === null ? null : <p className="break-words">{asked.hint}</p>}
        {parent === null ? null : <p>{startedFromText(race, parent)}</p>}
        {used.length === 0 ? null : <p>{used.join(' · ')}</p>}
      </div>
      {measured && start && isCurrentGoal ? (
        <div className="space-y-1">
          <p className="font-medium">
            {translate('fork.loops.adaptive.races.comparedWithStart', 'Compared with the start')}
          </p>
          <RaceChangeList changes={raceChanges(adaptive, start, measured)} />
        </div>
      ) : null}
      {notes.length === 0 ? null : (
        <ul className="space-y-0.5">
          {notes.map((note) => (
            <li key={note} className="break-words text-muted-foreground">
              {note}
            </li>
          ))}
        </ul>
      )}
      {candidate !== null && (canApply || canExport) ? (
        <div className="flex flex-wrap items-center gap-2">
          {canApply ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy || applyBlocked !== null}
              onClick={() => onApply?.(worker, candidate)}
            >
              {translate('fork.loops.adaptive.races.applyResult', 'Preview and apply')}
            </Button>
          ) : null}
          {canExport ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => onExport?.(candidate)}
            >
              {translate('fork.loops.adaptive.races.export', 'Export')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

/** Every worker of a race, also those that came to nothing, with what each one cost. */
export function LoopRaceWorkers({
  race,
  adaptive,
  revision,
  actions
}: {
  race: LoopRaceView
  adaptive: AdaptiveLoopConfig
  /** The revision of the loop's goal now. */
  revision: number | undefined
  actions: RaceResultActions
}): React.JSX.Element | null {
  const start = race.start?.measured
  const isCurrentGoal = !start || isOfGoal(revision, start)
  if (race.workers.length === 0) {
    return null
  }
  return (
    <div className="space-y-2">
      {isCurrentGoal ? null : (
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.races.otherGoal',
            "The goal has changed since this race, so its numbers aren't shown."
          )}
        </p>
      )}
      <ul className="space-y-2">
        {race.workers.map((worker) => (
          <WorkerItem
            key={worker.lane}
            worker={worker}
            race={race}
            adaptive={adaptive}
            isCurrentGoal={isCurrentGoal}
            actions={actions}
          />
        ))}
      </ul>
    </div>
  )
}
