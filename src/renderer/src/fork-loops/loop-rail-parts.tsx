import { Check, CircleHelp, Minus, X, type LucideIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { translate } from '@/i18n/i18n'
import type {
  IterationPhase,
  IterationSummary,
  LoopCaps,
  LoopSnapshot,
  LoopState,
  PauseReason
} from '../../../shared/fork-loops/loop-types'
import {
  adaptiveLoopView,
  costIsPartial,
  hasUnknownGoal
} from '../../../shared/fork-loops/adaptive-loop-view'
import { shownPauseDetail } from '../../../shared/fork-loops/adaptive-iteration-detail'
import type { AdaptiveIterationResult } from '../../../shared/fork-loops/adaptive-iteration-result'
import { adaptivePauseDetailCode } from '../../../shared/fork-loops/adaptive-loop-text'
import { personNeededIn } from '../../../shared/fork-loops/person-needed-text'
import { formatDollars } from '../../../shared/fork-loops/loop-dollars'
import { isRaceWaiting } from '../../../shared/fork-loops/loop-race'
import type { AdaptiveLoopStatus } from '../../../shared/fork-loops/adaptive-loop-status'
import { adaptiveStatusLabel, iterationResultLabel } from './adaptive/adaptive-status-labels'
import { partialCostText } from './adaptive/loop-money-text'
import { personNeededLabel } from './adaptive/person-needed-label'
import { formatLoopDuration } from './loop-duration-text'

export const PILL_BASE =
  'inline-flex w-fit shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap'
export const PILL_TONE: Record<LoopState, string> = {
  running: 'border-status-success-border bg-status-success-background text-status-success',
  'needs-you':
    'border-status-warning-border bg-status-warning-background text-status-warning-foreground',
  paused:
    'border-status-warning-border bg-status-warning-background text-status-warning-foreground',
  completed: 'border-status-success-border bg-status-success-background text-status-success',
  stopped: 'border-border bg-muted text-muted-foreground'
}

const INFO_TONE = 'border-status-info-border bg-status-info-background text-status-info'
// only a verified goal gets the success tone
const ADAPTIVE_TONE: Record<AdaptiveLoopStatus, string> = {
  working: INFO_TONE,
  checking: INFO_TONE,
  waiting: INFO_TONE,
  healthy: INFO_TONE,
  decision: PILL_TONE.paused,
  blocked: PILL_TONE.paused,
  paused: PILL_TONE.paused,
  'best-effort': PILL_TONE.paused,
  'result-unknown': PILL_TONE.paused,
  verified: PILL_TONE.completed,
  stopped: PILL_TONE.stopped
}

export const SECTION_HEADING =
  'text-[11px] font-semibold tracking-wider text-muted-foreground uppercase'

export function stateLabel(state: LoopState): string {
  switch (state) {
    case 'running':
      return translate('fork.loops.rail.state.running', 'Running')
    case 'needs-you':
      return translate('fork.loops.rail.state.needsYou', 'Needs you')
    case 'paused':
      return translate('fork.loops.rail.state.paused', 'Paused')
    case 'completed':
      return translate('fork.loops.rail.state.completed', 'Completed')
    case 'stopped':
      return translate('fork.loops.rail.state.stopped', 'Stopped')
  }
}

/** Pill text and tone; an unreachable host outranks the stored state because nothing is advancing. */
export function loopPill(
  loop: LoopSnapshot,
  now: number = Date.now()
): { label: string; tone: string } {
  if (loop.unverifiableSince !== undefined) {
    return {
      label: translate('fork.loops.rail.state.unverifiable', 'Unverifiable'),
      tone: PILL_TONE.paused
    }
  }
  const view = adaptiveLoopView(loop, now)
  if (view) {
    return { label: adaptiveStatusLabel(view), tone: ADAPTIVE_TONE[view.status] }
  }
  if (loop.state === 'completed' && hasUnknownGoal(loop)) {
    return {
      label: translate('fork.loops.adaptive.status.resultUnknown', 'Result unknown'),
      tone: PILL_TONE.paused
    }
  }
  return { label: stateLabel(loop.state), tone: PILL_TONE[loop.state] }
}

export function unverifiableHint(loop: LoopSnapshot): string | null {
  return loop.unverifiableSince === undefined
    ? null
    : translate(
        'fork.loops.rail.unverifiableHint',
        'The agent host is unreachable, so the loop is not advancing.'
      )
}

export function skippedTicksLabel(loop: LoopSnapshot): string | null {
  if (loop.skippedTicks <= 0) {
    return null
  }
  return loop.skippedTicks === 1
    ? translate('fork.loops.rail.skippedTicks_one', '{{count}} tick skipped', {
        count: loop.skippedTicks
      })
    : translate('fork.loops.rail.skippedTicks_other', '{{count}} ticks skipped', {
        count: loop.skippedTicks
      })
}

export function phaseLabel(phase: IterationPhase): string {
  switch (phase) {
    case 'relaunching':
      return translate('fork.loops.rail.phase.relaunching', 'Restarting the agent')
    case 'sending':
      return translate('fork.loops.rail.phase.sending', 'Sending the prompt')
    case 'working':
      return translate('fork.loops.rail.phase.working', 'Agent working')
    case 'needs-you':
      return translate('fork.loops.rail.phase.needsYou', 'Waiting on you')
    case 'checking':
      return translate('fork.loops.rail.phase.checking', 'Running the done check')
    case 'evaluating':
      return translate('fork.loops.rail.phase.evaluating', 'Evaluating the result')
    case 'waiting':
      return translate('fork.loops.rail.phase.waiting', 'Waiting for the next iteration')
  }
}

export function pauseReasonLabel(reason: PauseReason): string {
  switch (reason) {
    case 'user':
      return translate('fork.loops.rail.pause.user', 'Paused by you')
    case 'cap-iterations':
      return translate('fork.loops.rail.pause.capIterations', 'Iteration cap reached')
    case 'cap-time':
      return translate('fork.loops.rail.pause.capTime', 'Time cap reached')
    case 'cap-cost':
      return translate('fork.loops.rail.pause.capCost', 'Cost cap reached')
    case 'no-progress':
      return translate('fork.loops.rail.pause.noProgress', 'No progress in recent iterations')
    case 'protected-path':
      return translate('fork.loops.rail.pause.protectedPath', 'Touched a protected path')
    case 'agent-blocked':
      return translate('fork.loops.rail.pause.agentBlocked', 'The agent is blocked')
    case 'agent-decide':
      return translate('fork.loops.rail.pause.agentDecide', 'The agent needs a decision')
    case 'crashed':
      return translate('fork.loops.rail.pause.crashed', 'The agent kept crashing')
    case 'usage-limit':
      return translate('fork.loops.rail.pause.usageLimit', 'Agent usage limit reached')
    case 'interrupted-by-restart':
      return translate(
        'fork.loops.rail.pause.interruptedByRestart',
        'Interrupted by an app restart'
      )
    case 'unverifiable':
      return translate('fork.loops.rail.pause.unverifiable', 'Lost contact with the agent host')
    case 'ask-before-next':
      return translate('fork.loops.rail.pause.askBeforeNext', 'Waiting for your go-ahead')
    case 'queue-exhausted':
      return translate('fork.loops.rail.pause.queueExhausted', 'The queue is empty')
    case 'measurement-unavailable':
      return translate(
        'fork.loops.rail.pause.measurementUnavailable',
        'The goal could not be measured'
      )
    case 'checkpoint-recovery':
      return translate('fork.loops.rail.pause.checkpointRecovery', 'An earlier result was better')
    case 'handoff':
      return translate('fork.loops.rail.pause.handoff', 'A new session could not take over')
  }
}

export function presetSummary(loop: LoopSnapshot): string {
  const { pacing } = loop.config
  const preset =
    loop.preset === 'interval' && pacing.kind === 'interval'
      ? translate('fork.loops.rail.preset.interval', 'Every {{minutes}} min', {
          minutes: pacing.minutes
        })
      : loop.preset === 'queue'
        ? translate('fork.loops.rail.preset.queue', 'Work through a queue')
        : translate('fork.loops.rail.preset.untilDone', 'Until done')
  return `${preset} · ${loop.agents?.builder.agent ?? loop.agent}`
}

function iterationHeadline(loop: LoopSnapshot): string {
  const max = loop.config.caps.maxIterations
  const current = loop.currentIteration?.n
  if (current !== undefined) {
    return max === undefined
      ? translate('fork.loops.rail.iteration.current', 'Iteration {{n}}', { n: current })
      : translate('fork.loops.rail.iteration.currentOfMax', 'Iteration {{n}} of {{max}}', {
          n: current,
          max
        })
  }
  return max === undefined
    ? translate('fork.loops.rail.iteration.done', '{{n}} iterations done', {
        n: loop.iterationsCompleted
      })
    : translate('fork.loops.rail.iteration.doneOfMax', '{{n}} of {{max}} iterations done', {
        n: loop.iterationsCompleted,
        max
      })
}

/** A Standard loop's cost keeps the two decimals it always had. */
export function loopCostText(value: number, adaptive: boolean): string {
  return adaptive ? formatDollars(value) : `$${value.toFixed(2)}`
}

function percentOf(value: number, cap: number): number {
  return Math.min(100, Math.max(0, (value / cap) * 100))
}

function Meter({
  label,
  text,
  percent
}: {
  label: string
  text: string
  percent: number | null
}): React.JSX.Element {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span>{text}</span>
      </div>
      {percent === null ? null : <Progress value={percent} aria-label={label} />}
    </div>
  )
}

function CostMeter({
  loop,
  ofCap
}: {
  loop: LoopSnapshot
  ofCap: (spent: string, cap: string) => string
}): React.JSX.Element | null {
  const { maxCostUsd } = loop.config.caps
  const costText = (value: number): string =>
    loopCostText(value, loop.config.adaptive !== undefined)
  const label = translate('fork.loops.rail.meter.cost', 'Cost')
  if (costIsPartial(loop)) {
    const spent = loop.budget?.costMicros.spent ?? null
    return (
      <Meter
        label={label}
        text={partialCostText(spent === null ? null : spent / 1_000_000)}
        percent={null}
      />
    )
  }
  if (maxCostUsd === undefined) {
    return loop.costUsd === undefined ? null : (
      <Meter label={label} text={costText(loop.costUsd)} percent={null} />
    )
  }
  if (loop.pauseReason === 'cap-cost' && loop.pauseDetail === 'usage-unavailable') {
    return (
      <Meter
        label={label}
        text={translate('fork.loops.rail.meter.costUnavailable', 'Cost unavailable')}
        percent={null}
      />
    )
  }
  if (loop.costUsd === undefined) {
    return <Meter label={label} text={ofCap('—', costText(maxCostUsd))} percent={null} />
  }
  return (
    <Meter
      label={label}
      text={ofCap(costText(loop.costUsd), costText(maxCostUsd))}
      percent={percentOf(loop.costUsd, maxCostUsd)}
    />
  )
}

export function LoopMeters({ loop }: { loop: LoopSnapshot }): React.JSX.Element {
  const caps: LoopCaps = loop.config.caps
  const ofCap = (spent: string, cap: string): string =>
    translate('fork.loops.rail.meter.ofCap', '{{spent}} of {{cap}}', { spent, cap })
  return (
    <div className="space-y-2">
      <Meter
        label={iterationHeadline(loop)}
        text=""
        percent={
          caps.maxIterations === undefined
            ? null
            : percentOf(loop.iterationsCompleted, caps.maxIterations)
        }
      />
      {caps.maxActiveMinutes === undefined ? null : (
        <Meter
          label={translate('fork.loops.rail.meter.time', 'Time')}
          text={ofCap(formatLoopDuration(loop.activeMs), `${caps.maxActiveMinutes}m`)}
          percent={percentOf(loop.activeMs, caps.maxActiveMinutes * 60_000)}
        />
      )}
      <CostMeter loop={loop} ofCap={ofCap} />
    </div>
  )
}

function CheckBadge({ checkPass }: { checkPass: boolean | null }): React.JSX.Element {
  if (checkPass === null) {
    return (
      <Badge variant="outline">
        <Minus aria-hidden />
        {translate('fork.loops.rail.badge.none', 'No check')}
      </Badge>
    )
  }
  return checkPass ? (
    <Badge variant="outline">
      <Check className="text-status-success" aria-hidden />
      {translate('fork.loops.rail.badge.pass', 'Pass')}
    </Badge>
  ) : (
    <Badge variant="outline">
      <X className="text-destructive" aria-hidden />
      {translate('fork.loops.rail.badge.fail', 'Fail')}
    </Badge>
  )
}

const RESULT_GLYPH: Record<
  AdaptiveIterationResult['kind'],
  { icon: LucideIcon; tone: string } | null
> = {
  met: { icon: Check, tone: 'text-status-success' },
  'not-yet': { icon: X, tone: 'text-destructive' },
  reading: null,
  unknown: { icon: CircleHelp, tone: 'text-muted-foreground' }
}

function ResultBadge({ result }: { result: AdaptiveIterationResult }): React.JSX.Element {
  const glyph = RESULT_GLYPH[result.kind]
  return (
    <Badge variant="outline" className="min-w-0">
      {glyph ? <glyph.icon className={glyph.tone} aria-hidden /> : null}
      <span className="truncate">{iterationResultLabel(result)}</span>
    </Badge>
  )
}

export function IterationRow({
  iteration,
  result,
  onOpen
}: {
  iteration: IterationSummary
  /** What an adaptive loop's iteration did for its goal, shown in place of the done check. */
  result?: AdaptiveIterationResult
  onOpen: () => void
}): React.JSX.Element {
  const title = translate('fork.loops.rail.detail.title', 'Iteration {{n}}', { n: iteration.n })
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={result ? `${title} · ${iterationResultLabel(result)}` : title}
      className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <span className="w-7 shrink-0 text-muted-foreground">#{iteration.n}</span>
      {result ? <ResultBadge result={result} /> : <CheckBadge checkPass={iteration.checkPass} />}
      <span className="ml-auto shrink-0 font-mono">
        {iteration.added === null || iteration.removed === null
          ? ''
          : `+${iteration.added} −${iteration.removed}`}
      </span>
      <span className="w-12 shrink-0 text-right text-muted-foreground">
        {iteration.endedAt === null
          ? '…'
          : formatLoopDuration(iteration.endedAt - iteration.startedAt)}
      </span>
    </button>
  )
}

/** A pause can carry a code for its reason, which people shouldn't have to read. */
function pauseDetailText(loop: LoopSnapshot): string | undefined {
  switch (adaptivePauseDetailCode(loop)) {
    case 'usage-unmeasured':
      return translate(
        'fork.loops.adaptive.pauseDetail.usageUnmeasured',
        "Some usage wasn't measured. Say what to count, then resume."
      )
    case 'bound-unavailable':
      return translate(
        'fork.loops.adaptive.pauseDetail.boundUnavailable',
        "Quirky can't tell how much the next step could use."
      )
    case 'final-check-reserve':
      return translate(
        'fork.loops.adaptive.pauseDetail.finalCheckReserve',
        'What is left is kept back for the final check.'
      )
    case 'turn-stopped-at-limit':
      return translate(
        'fork.loops.adaptive.pauseDetail.turnStoppedAtLimit',
        'The agent ignored the interrupt, so Quirky closed its terminal at the time limit.'
      )
    case 'turn-did-not-stop':
      return translate(
        'fork.loops.adaptive.pauseDetail.turnDidNotStop',
        "The agent was still working at the time limit and Quirky couldn't confirm it stopped. Check its terminal before you resume."
      )
    case 'low-value-retries':
      return translate(
        'fork.loops.adaptive.pauseDetail.lowValueRetries',
        'Recent retries used the allowance without improving the result.'
      )
    case 'approaches-tried':
      return translate(
        'fork.loops.adaptive.pauseDetail.approachesTried',
        "A new session and a new approach didn't help. Add a note, change the level or stop."
      )
    case 'changes-used-up':
      return translate(
        'fork.loops.adaptive.pauseDetail.changesUsedUp',
        'All allowed changes of session, approach or agent are used.'
      )
    case 'no-eligible-agent':
      return translate(
        'fork.loops.adaptive.pauseDetail.noEligibleAgent',
        'None of the other agents can take over. Open Agents to see why.'
      )
    case 'agent-did-not-stop':
      return translate(
        'fork.loops.adaptive.pauseDetail.agentDidNotStop',
        "Quirky couldn't confirm that the old agent stopped. Unpin or close its tab, then resume. Resuming confirms that it stopped."
      )
    case 'own-agent-did-not-start':
      return translate(
        'fork.loops.adaptive.pauseDetail.ownAgentDidNotStart',
        "The loop's own agent didn't start. Check why it can't run, then resume."
      )
    case 'critic-rounds-used':
      return translate(
        'fork.loops.adaptive.pauseDetail.criticRoundsUsed',
        'The critic still has open findings after the last allowed review.'
      )
    case 'critic-unavailable':
      return translate(
        'fork.loops.adaptive.pauseDetail.criticUnavailable',
        "The critic couldn't give a usable answer. Open Agents to see why."
      )
    case null: {
      const shown = shownPauseDetail(loop)
      return loop.config.adaptive ? (personNeededIn(shown, personNeededLabel) ?? shown) : shown
    }
  }
}

export function LastCheck({ loop }: { loop: LoopSnapshot }): React.JSX.Element | null {
  // a done check from before the loop had a goal says nothing about why it paused
  const last = loop.config.adaptive
    ? undefined
    : loop.recentIterations.findLast((iteration) => iteration.checkPass !== null)
  const reason = !loop.pauseReason
    ? null
    : loop.race && isRaceWaiting(loop.race)
      ? translate('fork.loops.adaptive.races.pause', 'The last race needs your answer')
      : pauseReasonLabel(loop.pauseReason)
  const detail = pauseDetailText(loop)
  if (!last && !reason && !detail) {
    return null
  }
  return (
    <section className="space-y-1 rounded-md border border-border bg-card p-2 text-xs text-card-foreground">
      <h3 className={SECTION_HEADING}>
        {loop.config.adaptive
          ? translate('fork.loops.adaptive.pauseDetail.title', 'Why it paused')
          : translate('fork.loops.rail.lastCheck.title', 'Last check')}
      </h3>
      {last ? (
        <p>
          {last.checkPass
            ? translate('fork.loops.rail.lastCheck.passed', 'Passed in iteration {{n}}', {
                n: last.n
              })
            : translate('fork.loops.rail.lastCheck.failed', 'Failed in iteration {{n}}', {
                n: last.n
              })}
        </p>
      ) : null}
      {reason ? <p className="text-muted-foreground">{reason}</p> : null}
      {detail ? <p className="break-words">{detail}</p> : null}
    </section>
  )
}
