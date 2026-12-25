import type { MeasurementRelation } from '../../../../packages/plugin-sdk/objective-comparison'
import { translate } from '@/i18n/i18n'
import {
  offeredResults,
  type LoopRaceView,
  type RaceWorkerView
} from '../../../../shared/fork-loops/loop-race'
import type {
  RaceModeDoubt,
  RaceModeVerdict
} from '../../../../shared/fork-loops/loop-race-comparison'
import { raceRefusalFrom } from '../../../../shared/fork-loops/loop-race-eligibility'
import {
  raceReasonCode,
  raceWorkerReasonCode
} from '../../../../shared/fork-loops/loop-race-reasons'
import { withReasonText } from '../../../../shared/fork-loops/loop-reason-text'
import { hostIneligibleText } from './loop-agents-text'
import { loopReasonLabel } from './loop-reason-label'
import { raceRefusalMessage } from './race-refusal-text'

export function workerName(lane: number): string {
  return translate('fork.loops.adaptive.races.worker', 'Worker {{n}}', { n: lane })
}

function workingText(count: number): string {
  if (count === 0) {
    return translate('fork.loops.adaptive.races.state.preparing', 'Preparing the workers')
  }
  return count === 1
    ? translate('fork.loops.adaptive.races.state.working_one', '1 working')
    : translate('fork.loops.adaptive.races.state.working_other', '{{count}} working', { count })
}

export function isWorking({ state }: Pick<RaceWorkerView, 'state'>): boolean {
  return state === 'sent' || state === 'stopping' || state === 'unknown-end'
}

/** What the race does now, or how it ended. */
export function raceStateText(race: LoopRaceView): string {
  const { selected, state, workers } = race
  switch (state) {
    case 'requested':
      return translate(
        'fork.loops.adaptive.races.state.requested',
        'Waiting for the loop to reach its next step.'
      )
    case 'calibrating':
      return translate('fork.loops.adaptive.races.state.calibrating', 'Measuring the start')
    case 'running':
      return workingText(workers.filter(isWorking).length)
    case 'checking':
      return translate('fork.loops.adaptive.races.state.checking', 'Checking results')
    case 'selected':
    case 'applying':
      return translate('fork.loops.adaptive.races.state.applying', 'Applying a result')
    case 'needs-choice':
      return offeredResults(race).length > 1
        ? translate(
            'fork.loops.adaptive.races.state.choice',
            'Two or more results are worth keeping. Pick one, or keep your files.'
          )
        : translate(
            'fork.loops.adaptive.races.state.oneResult',
            'One result is ready. Apply it, or keep your files.'
          )
    case 'conflict':
      return translate(
        'fork.loops.adaptive.races.state.conflict',
        'Files changed while the race ran, so nothing was applied.'
      )
    case 'interrupted':
      return translate(
        'fork.loops.adaptive.races.state.interrupted',
        'The race broke off. Nothing was applied.'
      )
    case 'applied': {
      const lane = workers.find(({ candidate }) => candidate === selected)?.lane
      return lane === undefined
        ? translate('fork.loops.adaptive.races.state.appliedOne', 'Applied one result.')
        : translate(
            'fork.loops.adaptive.races.state.applied',
            'Applied the result of worker {{n}}. The loop checks it again in your workspace.',
            { n: lane }
          )
    }
    case 'kept':
      return translate('fork.loops.adaptive.races.state.kept', "The race didn't change your files.")
    case 'compared':
      return translate(
        'fork.loops.adaptive.races.state.compared',
        "This comparison is finished. It didn't change your files."
      )
    case 'cancelled':
      return translate(
        'fork.loops.adaptive.races.state.cancelled',
        'The race was stopped. Nothing was applied.'
      )
    case 'failed':
      return translate(
        'fork.loops.adaptive.races.state.failed',
        "The race couldn't finish. Nothing was applied."
      )
    default:
      return translate(
        'fork.loops.adaptive.races.state.unknown',
        "This version of Quirky doesn't know this state. Update Quirky to see it."
      )
  }
}

/** Why it came to that; null when the state already says it. */
export function raceReasonText({ reason }: Pick<LoopRaceView, 'reason'>): string | null {
  if (reason === null) {
    return null
  }
  const refusal = raceRefusalFrom(reason)
  if (refusal) {
    return raceRefusalMessage(refusal)
  }
  switch (raceReasonCode(reason)) {
    case null:
      return withReasonText(reason, loopReasonLabel)
    case 'restarted':
      return translate(
        'fork.loops.adaptive.races.reason.restarted',
        'Quirky restarted during the race.'
      )
    case 'loop-ended':
      return translate(
        'fork.loops.adaptive.races.reason.loopEnded',
        'The loop ended during the race.'
      )
    case 'loop-finished':
      return translate(
        'fork.loops.adaptive.races.reason.loopFinished',
        'The loop finished before the race could start.'
      )
    case 'loop-paused':
      return translate(
        'fork.loops.adaptive.races.reason.loopPaused',
        'The loop paused before the race could start.'
      )
    case 'not-resumed':
      return translate(
        'fork.loops.adaptive.races.reason.notResumed',
        "The loop couldn't be resumed, so the race didn't run."
      )
    case 'kept-by-person':
      return translate('fork.loops.adaptive.races.reason.keptByPerson', 'You kept your files.')
    case 'nothing-better':
      return translate(
        'fork.loops.adaptive.races.reason.nothingBetter',
        'No result was better than the start.'
      )
    case 'nothing-checked':
      return translate(
        'fork.loops.adaptive.races.reason.nothingChecked',
        'No worker left a result that could be checked.'
      )
    case 'better-not-writable':
      return translate(
        'fork.loops.adaptive.races.reason.betterNotWritable',
        "A result was better than the start, but Quirky can't write its files into your workspace. Export it instead."
      )
    case 'some-unchecked':
      return translate(
        'fork.loops.adaptive.races.reason.someUnchecked',
        "No checked result was better than the start, and some results couldn't be checked."
      )
    case 'out-of-time':
      return translate(
        'fork.loops.adaptive.races.reason.outOfTime',
        'The race ran out of time before every result was checked.'
      )
    case 'none-started':
      return translate('fork.loops.adaptive.races.reason.noneStarted', 'No worker could start.')
    case 'paused-first':
      return translate(
        'fork.loops.adaptive.races.reason.pausedFirst',
        'The loop was paused before the result was applied.'
      )
    case 'uncompared':
      return translate(
        'fork.loops.adaptive.races.reason.uncompared',
        'Quirky stopped before it could tell whether your files match the checked ones.'
      )
    case 'unchecked-mix':
      return uncheckedMixText()
    case 'stopped':
    case 'needs-person':
      return null
  }
}

export function uncheckedMixText(): string {
  return translate(
    'fork.loops.adaptive.races.uncheckedMix',
    "Your changes plus this result haven't been checked together."
  )
}

export function workerStateText({
  state,
  duplicateOf
}: Pick<RaceWorkerView, 'state' | 'duplicateOf'>): string {
  switch (state) {
    case 'reserved':
      return translate('fork.loops.adaptive.races.workerState.reserved', 'Not started yet')
    case 'creating':
      return translate(
        'fork.loops.adaptive.races.workerState.creating',
        'Preparing its copy of the workspace'
      )
    case 'launching':
      return translate('fork.loops.adaptive.races.workerState.launching', 'Starting its agent')
    case 'sent':
      return translate('fork.loops.adaptive.races.workerState.sent', 'Working')
    case 'stopping':
      return translate('fork.loops.adaptive.races.workerState.stopping', 'Stopping')
    case 'stopped':
      return translate('fork.loops.adaptive.races.workerState.stopped', 'Saving its files')
    case 'submitted':
      return translate('fork.loops.adaptive.races.workerState.submitted', 'Waiting to be checked')
    case 'checked':
      return translate('fork.loops.adaptive.races.workerState.checked', 'Checked')
    case 'duplicate':
      return duplicateOf === null
        ? translate(
            'fork.loops.adaptive.races.workerState.duplicate',
            'Same files as another worker'
          )
        : translate(
            'fork.loops.adaptive.races.workerState.duplicateOf',
            'Same files as worker {{n}}',
            { n: duplicateOf }
          )
    case 'unchanged':
      return translate('fork.loops.adaptive.races.workerState.unchanged', 'No changes')
    case 'unverified':
      return translate('fork.loops.adaptive.races.workerState.unverified', "Couldn't be checked")
    case 'failed':
      return translate('fork.loops.adaptive.races.workerState.failed', 'Failed')
    case 'late':
      return translate('fork.loops.adaptive.races.workerState.late', 'Finished too late')
    case 'cancelled':
      return translate('fork.loops.adaptive.races.workerState.cancelled', 'Stopped')
    case 'unknown-end':
      return translate(
        'fork.loops.adaptive.races.workerState.unknownEnd',
        "Quirky couldn't confirm that its agent stopped"
      )
    default:
      return translate('fork.loops.adaptive.races.workerState.unknown', 'Unknown state')
  }
}

/** Why a worker ended as it did; what a launch or a command printed stays as it is. */
export function workerReasonText(reason: string): string {
  switch (raceWorkerReasonCode(reason)) {
    case 'time-up':
      return translate('fork.loops.adaptive.races.workerReason.timeUp', 'Its time was used up.')
    case 'no-time-to-start':
      return translate(
        'fork.loops.adaptive.races.workerReason.noTimeToStart',
        'Its time was used up before it could start.'
      )
    case 'agent-ended':
      return translate(
        'fork.loops.adaptive.races.workerReason.agentEnded',
        'Its agent ended by itself.'
      )
    case 'agent-ended-early':
      return translate(
        'fork.loops.adaptive.races.workerReason.agentEndedEarly',
        'Its agent ended while starting.'
      )
    case 'waits-for-answer':
      return translate(
        'fork.loops.adaptive.races.workerReason.waitsForAnswer',
        'Its agent is waiting for your answer. Open its workspace to give it.'
      )
    case 'loop-paused':
      return translate(
        'fork.loops.adaptive.races.workerReason.loopPaused',
        'The loop was paused before it got its prompt.'
      )
    case 'race-stopped':
      return translate(
        'fork.loops.adaptive.races.workerReason.raceStopped',
        'The race was stopped.'
      )
    case 'race-ended':
      return translate('fork.loops.adaptive.races.workerReason.raceEnded', 'The race ended first.')
    case 'race-moved-on':
      return translate(
        'fork.loops.adaptive.races.workerReason.raceMovedOn',
        'The race had moved on.'
      )
    case 'race-out-of-time':
      return translate(
        'fork.loops.adaptive.races.workerReason.raceOutOfTime',
        'The race ran out of time.'
      )
    case 'quirky-stopped':
      return translate(
        'fork.loops.adaptive.races.workerReason.quirkyStopped',
        'Quirky stopped while it worked.'
      )
    case 'ended-later':
      return translate(
        'fork.loops.adaptive.races.workerReason.endedLater',
        "Its agent was only ended later, so its files weren't used."
      )
    case 'unseen':
      return workerStateText({ state: 'unknown-end', duplicateOf: null })
    case null: {
      const refusal = raceRefusalFrom(reason)
      return refusal
        ? raceRefusalMessage(refusal)
        : (hostIneligibleText(reason) ?? withReasonText(reason, loopReasonLabel))
    }
  }
}

export function relationText(relation: MeasurementRelation): string {
  switch (relation) {
    case 'better':
      return translate('fork.loops.adaptive.races.relation.better', 'Better')
    case 'worse':
      return translate('fork.loops.adaptive.races.relation.worse', 'Worse')
    case 'equal':
      return translate('fork.loops.adaptive.races.relation.equal', 'No real change')
    case 'uncertain':
      return translate('fork.loops.adaptive.races.relation.uncertain', 'Too close to tell')
    case 'unknown':
      return translate('fork.loops.adaptive.races.relation.unknown', "Can't be compared")
  }
}

export function raceValueText(value: number | null, unit: string): string {
  if (value === null) {
    return translate('fork.loops.adaptive.results.notMeasured', 'Not measured')
  }
  if (unit === 'pass') {
    return value === 1
      ? translate('fork.loops.adaptive.races.pass', 'Pass')
      : translate('fork.loops.adaptive.races.fail', 'Fail')
  }
  return `${value} ${unit}`.trim()
}

function doubtText(doubt: RaceModeDoubt): string {
  switch (doubt) {
    case 'different-start':
      return translate(
        'fork.loops.adaptive.races.doubt.differentStart',
        'They started from different files.'
      )
    case 'different-goal':
      return translate(
        'fork.loops.adaptive.races.doubt.differentGoal',
        'The goal changed in between.'
      )
    case 'different-machine':
      return translate(
        'fork.loops.adaptive.races.doubt.differentMachine',
        "They weren't measured on the same machine."
      )
    case 'different-workers':
      return translate(
        'fork.loops.adaptive.races.doubt.differentWorkers',
        'They used different agents.'
      )
    case 'different-shares':
      return translate(
        'fork.loops.adaptive.races.doubt.differentShares',
        'Their workers had different limits.'
      )
    case 'cost-unknown':
      return translate(
        'fork.loops.adaptive.races.doubt.costUnknown',
        'Not all of their cost was measured.'
      )
    case 'different-spending':
      return translate(
        'fork.loops.adaptive.races.doubt.differentSpending',
        'One spent over 10% more than the other.'
      )
    case 'no-result':
      return translate(
        'fork.loops.adaptive.races.doubt.noResult',
        'One of them has no single best result.'
      )
    case 'result-unmeasured':
      return translate(
        'fork.loops.adaptive.races.doubt.resultUnmeasured',
        "Part of a result wasn't measured."
      )
    case 'readings-overlap':
      return translate(
        'fork.loops.adaptive.races.doubt.readingsOverlap',
        'Their readings are too close to tell apart.'
      )
    case 'trade-off':
      return translate('fork.loops.adaptive.races.doubt.tradeOff', 'Each did better on something.')
  }
}

/** Which order of work did better, and why nobody can tell. One pair of runs, never advice. */
export function raceModesText(modes: RaceModeVerdict): { verdict: string; why: string[] } {
  switch (modes.verdict) {
    case 'race-better':
      return {
        verdict: translate(
          'fork.loops.adaptive.races.modes.raceBetter',
          'At the same budget, more work at once did better this time.'
        ),
        why: []
      }
    case 'sequential-better':
      return {
        verdict: translate(
          'fork.loops.adaptive.races.modes.sequentialBetter',
          'At the same budget, building on earlier results did better this time.'
        ),
        why: []
      }
    case 'same':
      return {
        verdict: translate(
          'fork.loops.adaptive.races.modes.same',
          'At the same budget, both did equally well this time.'
        ),
        why: []
      }
    case 'inconclusive':
      return {
        verdict: translate(
          'fork.loops.adaptive.races.modes.inconclusive',
          "There isn't enough evidence to tell which way of working did better."
        ),
        why: modes.doubts.map(doubtText)
      }
  }
}
