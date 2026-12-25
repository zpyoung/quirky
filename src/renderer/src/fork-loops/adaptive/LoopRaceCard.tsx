import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import type { LoopAnswerRaceParams } from '../../../../shared/fork-loops/loop-race-api'
import {
  isRaceOpen,
  isRaceWaiting,
  type LoopRaceView
} from '../../../../shared/fork-loops/loop-race'
import { RACE_WORKER_UNSEEN } from '../../../../shared/fork-loops/loop-race-reasons'
import { formatDollars } from '../../../../shared/fork-loops/loop-dollars'
import { formatLoopDuration } from '../loop-duration-text'
import { LoopRaceWorkers, RaceChangeList, type RaceResultActions } from './LoopRaceWorkers'
import { isOfGoal, namedChanges } from './race-measurements'
import { offeredResults, raceModesText, raceReasonText, raceStateText } from './race-text'

export type RaceAnswer = Exclude<LoopAnswerRaceParams['answer'], { kind: 'apply' }>

export type LoopRaceActions = RaceResultActions & {
  onAnswer: (answer: RaceAnswer) => void
  /** Runs the same agents again in the other order; null when that would tell nothing. */
  onCompare: (() => void) | null
}

/** Whether something an interrupted race had saved can still be checked. */
function hasSavedResults({ start, state, workers }: LoopRaceView): boolean {
  return (
    state === 'interrupted' &&
    Boolean(start?.measured) &&
    workers.some((worker) => worker.state === 'submitted' || worker.state === 'checked')
  )
}

function RaceAnswers({
  race,
  busy,
  applyBlocked,
  onAnswer
}: { race: LoopRaceView } & Pick<
  LoopRaceActions,
  'busy' | 'applyBlocked' | 'onAnswer'
>): React.JSX.Element {
  const canApply = race.purpose === 'apply' && offeredResults(race).length > 0
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {hasSavedResults(race) ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onAnswer({ kind: 'check-saved' })}
          >
            {translate('fork.loops.adaptive.races.checkSaved', 'Check saved results')}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => onAnswer({ kind: 'keep-current' })}
        >
          {translate('fork.loops.adaptive.races.keep', 'Keep my files')}
        </Button>
      </div>
      {canApply && applyBlocked !== null ? (
        <p className="text-xs text-muted-foreground">{applyBlocked}</p>
      ) : null}
    </div>
  )
}

/** What the race cost, and what its best result bought over the start's first worker alone. */
function RaceGainSummary({
  race: { gain, start },
  adaptive,
  revision
}: {
  race: LoopRaceView
  adaptive: AdaptiveLoopConfig
  revision: number | undefined
}): React.JSX.Element | null {
  if (!gain) {
    return null
  }
  const { distinct, elapsedMs, overFirst, passing, spentUsd } = gain
  const isCurrentGoal = !start?.measured || isOfGoal(revision, start.measured)
  const bought = overFirst?.some(({ relation }) => relation !== 'equal') ? overFirst : null
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>
        {[
          spentUsd === null
            ? translate('fork.loops.adaptive.races.costUnknown', 'Cost not measured')
            : translate('fork.loops.adaptive.races.cost', 'Cost: {{amount}}', {
                amount: formatDollars(spentUsd)
              }),
          translate('fork.loops.adaptive.races.time', 'Time: {{time}}', {
            time: formatLoopDuration(elapsedMs)
          }),
          translate(
            'fork.loops.adaptive.races.passing',
            '{{passing}} of {{distinct}} different results usable',
            { passing, distinct }
          )
        ].join(' · ')}
      </p>
      {bought && isCurrentGoal ? (
        <>
          <p>
            {translate(
              'fork.loops.adaptive.races.overFirst',
              'Best result compared with worker 1 alone'
            )}
          </p>
          <RaceChangeList changes={namedChanges(adaptive, bought)} />
        </>
      ) : null}
    </div>
  )
}

function KeptWorktrees({ retained }: Pick<LoopRaceView, 'retained'>): React.JSX.Element | null {
  if (retained.length === 0) {
    return null
  }
  const title = translate('fork.loops.adaptive.races.keptCopies', 'Copies Quirky kept')
  return (
    <section aria-label={title} className="space-y-1 text-xs">
      <h4 className="text-muted-foreground">{title}</h4>
      <ul className="space-y-1">
        {retained.map(({ path, reason }) => (
          <li key={path}>
            <span className="block font-mono break-all">{path}</span>
            <span className="block break-words text-muted-foreground">
              {reason === RACE_WORKER_UNSEEN
                ? translate(
                    'fork.loops.adaptive.races.keptUnseen',
                    "Quirky kept this workspace because it couldn't confirm the agent stopped."
                  )
                : reason}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** One race: where it stands, what each worker made, and what a person may do about it. */
export function LoopRaceCard({
  race,
  adaptive,
  revision,
  actions
}: {
  race: LoopRaceView
  adaptive: AdaptiveLoopConfig
  revision: number | undefined
  actions: LoopRaceActions
}): React.JSX.Element {
  const { modes, purpose, retained, trigger } = race
  const { busy, onAnswer, onCompare } = actions
  const isWaiting = isRaceWaiting(race)
  const reason = raceReasonText(race)
  const verdict = modes && raceModesText(modes)
  const heading =
    purpose === 'compare'
      ? translate('fork.loops.adaptive.races.comparison', 'Comparison')
      : translate('fork.loops.adaptive.races.race', 'Race')
  const card = (
    <section
      aria-label={heading}
      className={cn(
        'space-y-2 rounded-md border bg-card p-3 text-card-foreground',
        isWaiting ? 'border-status-warning-border' : 'border-border'
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <h3 className="text-xs font-medium">{heading}</h3>
        {trigger === 'stall' ? (
          <Badge variant="outline">
            {translate('fork.loops.adaptive.races.afterStall', 'After a stall')}
          </Badge>
        ) : null}
      </div>
      <p role="status" className="text-sm break-words">
        {raceStateText(race)}
      </p>
      {reason === null ? null : (
        <p className="text-xs break-words text-muted-foreground">{reason}</p>
      )}
      {verdict ? (
        <div className="space-y-0.5 text-xs">
          <p>{verdict.verdict}</p>
          {verdict.why.map((why) => (
            <p key={why} className="text-muted-foreground">
              {why}
            </p>
          ))}
        </div>
      ) : null}
      <LoopRaceWorkers race={race} adaptive={adaptive} revision={revision} actions={actions} />
      <RaceGainSummary race={race} adaptive={adaptive} revision={revision} />
      <KeptWorktrees retained={retained} />
      {actions.onExport && race.alternatives.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.races.exportOnly',
            'Other results can be exported, not applied.'
          )}
        </p>
      ) : null}
      {isWaiting ? (
        <RaceAnswers race={race} {...actions} />
      ) : isRaceOpen(race) ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => onAnswer({ kind: 'cancel' })}
        >
          {translate('fork.loops.adaptive.races.stop', 'Stop the race')}
        </Button>
      ) : null}
      {onCompare ? (
        <div className="space-y-1">
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCompare}>
            {race.config.waves === race.config.approaches.length
              ? translate('fork.loops.adaptive.races.compareAtOnce', 'Compare with all at once')
              : translate(
                  'fork.loops.adaptive.races.compareOneAtATime',
                  'Compare with one at a time'
                )}
          </Button>
          <p className="text-xs text-muted-foreground">
            {translate(
              'fork.loops.adaptive.races.compareHint',
              'Runs the same agents again from the same start and may cost as much. It never changes your files.'
            )}
          </p>
        </div>
      ) : null}
    </section>
  )
  return isWaiting ? <SecuritySurface>{card}</SecuritySurface> : card
}
