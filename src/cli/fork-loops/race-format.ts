import { isCompleteQuality } from '../../packages/plugin-sdk/budget-reservations'
import type { CandidateStanding } from '../../packages/plugin-sdk/objective-comparison'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { LoopObservation } from '../../shared/fork-loops/adaptive-observation'
import { ADAPTIVE_CHECK_TEXT } from '../../shared/fork-loops/adaptive-loop-text'
import { observedSignalName } from '../../shared/fork-loops/adaptive-signal-name'
import { redactLoopAttemptText } from '../../shared/fork-loops/loop-attempt'
import { raceWorkerShare } from '../../shared/fork-loops/loop-budget-terms'
import { formatDollars } from '../../shared/fork-loops/loop-dollars'
import {
  hasSavedResults,
  isRaceOpen,
  isRaceWaiting,
  offeredResults,
  type LoopRaceView,
  type RaceMeasurement,
  type RaceState,
  type RaceWorkerState,
  type RaceWorkerView
} from '../../shared/fork-loops/loop-race'
import type {
  RaceDelta,
  RaceModeDoubt,
  RaceModeVerdict
} from '../../shared/fork-loops/loop-race-comparison'
import { loopReasonText, withReasonText } from '../../shared/fork-loops/loop-reason-text'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { formatValue } from './adaptive-format'
import { formatMinutes, plural } from './budget-format'
import { textOfCode } from './newer-host-code'

const RACE_STATE_TEXT = {
  requested: 'waiting for the loop to reach its next step',
  calibrating: 'measuring the start',
  running: 'racing',
  checking: 'checking results',
  selected: 'applying a result',
  applying: 'applying a result',
  'needs-choice': 'needs your choice',
  conflict: 'files changed while it ran, so nothing was applied; needs your choice',
  interrupted: 'broke off, nothing was applied; needs your choice',
  applied: 'applied one result',
  kept: "didn't change your files",
  compared: "comparison finished, didn't change your files",
  cancelled: 'stopped, nothing was applied',
  failed: "couldn't finish, nothing was applied"
} as const satisfies Record<RaceState, string>

const WORKER_STATE_TEXT = {
  reserved: 'not started yet',
  creating: 'preparing its copy of the workspace',
  launching: 'starting its agent',
  sent: 'working',
  stopping: 'stopping',
  stopped: 'saving its files',
  submitted: 'waiting to be checked',
  checked: 'checked',
  duplicate: 'same files as another worker',
  unchanged: 'no changes',
  unverified: "couldn't be checked",
  failed: 'failed',
  late: 'finished too late',
  cancelled: 'stopped',
  'unknown-end': "Quirky couldn't confirm that its agent stopped"
} as const satisfies Record<RaceWorkerState, string>

const STANDING_TEXT = {
  frontier: 'among the best',
  dominated: 'another result or the start is better',
  infeasible: 'misses a limit of the goal',
  inconclusive: 'partly unknown',
  'not-comparable': "can't be compared",
  withdrawn: "can't be used any more",
  unreadable: "can't be compared"
} as const satisfies Record<CandidateStanding, string>

const RELATION_TEXT = {
  better: 'better',
  worse: 'worse',
  equal: 'no real change',
  uncertain: 'too close to tell',
  unknown: "can't be compared"
} as const satisfies Record<RaceDelta[number]['relation'], string>

const DOUBT_TEXT = {
  'different-start': 'they started from different files',
  'different-goal': 'the goal changed in between',
  'different-machine': "they weren't measured on the same machine",
  'different-workers': 'they used different agents',
  'different-shares': 'their workers had different limits',
  'cost-unknown': 'not all of their cost was measured',
  'different-spending': 'one spent over 10% more than the other',
  'no-result': 'one of them has no single best result',
  'result-unmeasured': "part of a result wasn't measured",
  'readings-overlap': 'their readings are too close to tell apart',
  'trade-off': 'each did better on something'
} as const satisfies Record<RaceModeDoubt, string>

/** A reason can hold what a failed launch or command printed. */
function reasonLines(reason: string | null, indent: string): string[] {
  const text = redactLoopAttemptText(reason)
  return text === null ? [] : [`${indent}${withReasonText(text, loopReasonText)}`]
}

type Measured = Pick<LoopObservation, 'signalId' | 'source' | 'value'>

/** Every measurement of a race, which knows what its ids meant even after the goal was edited. */
function measurementsOf({ start, workers }: LoopRaceView): Measured[] {
  return [start?.measured, ...workers.map(({ measured }) => measured)].flatMap(
    (measured) => measured?.observations ?? []
  )
}

function nameOf(
  signalId: string,
  measured: readonly Measured[],
  goal: AdaptiveLoopConfig | undefined
): string {
  const seen = measured.find((observation) => observation.signalId === signalId)
  return (seen && observedSignalName(goal, seen)) ?? signalId
}

function formatMeasurement(
  measurement: RaceMeasurement | null,
  goal: AdaptiveLoopConfig | undefined
): string {
  const observations = measurement?.observations ?? []
  if (observations.length === 0) {
    return 'not measured'
  }
  return [...new Set(observations.map(({ signalId }) => signalId))]
    .map((signalId) => {
      const readings = observations.filter((observation) => observation.signalId === signalId)
      const values = [...new Set(readings.map(({ value }) => formatValue(value)))]
      return `${nameOf(signalId, readings, goal)} ${values.join(', ')}`
    })
    .join('; ')
}

function formatDelta(
  delta: RaceDelta,
  measured: readonly Measured[],
  goal: AdaptiveLoopConfig | undefined
): string {
  return delta
    .map(({ id, from, to, relation }) => {
      const isCheck = measured.some(
        ({ signalId, value }) => signalId === id && (value.kind === 'pass' || value.kind === 'fail')
      )
      const shown = (value: number | null): string =>
        value === null
          ? 'not measured'
          : isCheck
            ? ADAPTIVE_CHECK_TEXT[value === 1 ? 'pass' : 'fail']
            : `${value}`
      return `${nameOf(id, measured, goal)} ${shown(from)} to ${shown(to)} (${textOfCode(RELATION_TEXT, relation)})`
    })
    .join('; ')
}

/** An amount nobody measured in full is never shown as the whole cost, and never as zero. */
function formatCost({ usd, heldUsd, quality }: RaceWorkerView['cost']): string {
  const isPart = quality !== 'none' && !isCompleteQuality(quality)
  const spent =
    usd === null || (isPart && usd === 0)
      ? 'cost not measured'
      : `${isPart ? 'at least ' : ''}${formatDollars(usd)}`
  return heldUsd ? `${spent}, ${formatDollars(heldUsd)} held` : spent
}

function formatWorker(worker: RaceWorkerView, goal: AdaptiveLoopConfig | undefined): string[] {
  const { lane, wave, asked, ran, state, duplicateOf, standing, parent, candidate } = worker
  const { agent, model, effort } = ran ?? asked
  const binding = [model ?? 'default model', ...(effort === null ? [] : [`${effort} effort`])]
  const hasResult = state === 'checked'
  return [
    [
      `  Worker ${lane}, wave ${wave}: ${agent} (${binding.join(', ')})`,
      state === 'duplicate' && duplicateOf !== null
        ? `same files as worker ${duplicateOf}`
        : textOfCode(WORKER_STATE_TEXT, state),
      ...(hasResult && standing ? [textOfCode(STANDING_TEXT, standing)] : []),
      worker.activeMs === null ? 'time unknown' : formatMinutes(worker.activeMs),
      formatCost(worker.cost)
    ].join('  '),
    ...reasonLines(worker.reason, '    '),
    ...(asked.hint === null ? [] : [`    Asked to try: ${asked.hint}`]),
    ...(candidate === null
      ? []
      : [
          `    Result: checkpoint ${candidate}${parent === null ? '' : `, from checkpoint ${parent}`}  ${formatMeasurement(worker.measured, goal)}`
        ])
  ]
}

function formatModes(modes: RaceModeVerdict): string {
  switch (modes.verdict) {
    case 'race-better':
      return 'At the same budget, more work at once did better this time.'
    case 'sequential-better':
      return 'At the same budget, building on earlier results did better this time.'
    case 'same':
      return 'At the same budget, both did equally well this time.'
    case 'inconclusive':
      return `There isn't enough evidence to tell which way of working did better: ${modes.doubts.map((doubt) => textOfCode(DOUBT_TEXT, doubt)).join('; ')}.`
    default:
      return "This version of Quirky can't read which way of working did better."
  }
}

function formatGain(race: LoopRaceView, goal: AdaptiveLoopConfig | undefined): string[] {
  const { gain } = race
  if (!gain) {
    return []
  }
  const measured = measurementsOf(race)
  return [
    ...(gain.overStart
      ? [`  Best result compared with the start: ${formatDelta(gain.overStart, measured, goal)}`]
      : []),
    ...(gain.overFirst
      ? [
          `  Best result compared with worker 1 alone: ${formatDelta(gain.overFirst, measured, goal)}`
        ]
      : []),
    `  ${gain.passing} of ${gain.distinct} different results usable  ${formatMinutes(gain.elapsedMs)}  ${gain.spentUsd === null ? 'Cost not measured' : formatDollars(gain.spentUsd)}`
  ]
}

/** The commands a race takes an answer with, only while it takes one. */
function formatAnswers(race: LoopRaceView): string[] {
  const { id, loopId, state, purpose, start, workers } = race
  if (!isRaceOpen(race)) {
    return []
  }
  const answer = `quirky loop race-answer ${loopId} ${id}`
  const isWaiting = isRaceWaiting(race)
  const results = purpose === 'compare' ? [] : offeredResults(race)
  return [
    ...(isWaiting && results.length > 0
      ? [
          `  Results to apply: ${results.map((checkpoint) => `checkpoint ${checkpoint}`).join(', ')}`,
          `    See one and get its token: quirky loop restore ${loopId} <checkpoint>`,
          `    Apply it: ${answer} --apply <checkpoint> --token <token> --owned`
        ]
      : []),
    ...(hasSavedResults(state, start?.measured, workers)
      ? [`  Check saved results: ${answer} --check-saved`]
      : []),
    isWaiting ? `  Keep your files: ${answer} --keep` : `  Stop the race: ${answer} --stop`
  ]
}

function formatRace(race: LoopRaceView, goal: AdaptiveLoopConfig | undefined): string[] {
  const { id, state, reason, purpose, trigger, compareWith, config, start, workers } = race
  const { modes, retained, saved } = race
  const others = state === 'applied' ? saved.filter((result) => result !== race.selected) : saved
  return [
    [
      id,
      textOfCode(RACE_STATE_TEXT, state),
      trigger === 'person' ? 'asked for by a person' : 'started when progress stalled',
      `${plural(config.waves, 'wave')}`,
      ...(purpose === 'compare' ? [`compared with ${compareWith ?? 'another race'}`] : [])
    ].join('  '),
    ...reasonLines(reason, '  '),
    start
      ? `  Start: checkpoint ${start.checkpoint}  ${formatMeasurement(start.measured, goal)}`
      : '  Start: not saved yet',
    ...workers.flatMap((worker) => formatWorker(worker, goal)),
    ...formatGain(race, goal),
    ...(modes ? [`  ${formatModes(modes)}`] : []),
    ...(!isRaceOpen(race) && others.length > 0
      ? [
          `  Saved results: ${others.map((checkpoint) => `checkpoint ${checkpoint}`).join(', ')}. Copy one out with: quirky loop restore ${race.loopId} <checkpoint> --export`
        ]
      : []),
    ...retained.map((kept) => `  Quirky kept the copy at ${kept.path}: ${kept.reason}`),
    ...formatAnswers(race)
  ]
}

/** `goal` names what was measured, and is absent when the loop no longer has one to read. */
export function formatLoopRaces(
  races: readonly LoopRaceView[],
  goal: AdaptiveLoopConfig | undefined
): string {
  return races.length === 0
    ? 'This loop has not raced.'
    : races.map((race) => formatRace(race, goal).join('\n')).join('\n\n')
}

/** What a request or an answer led to. */
export function formatRaceChange(race: LoopRaceView): string {
  const { id, loopId, state, reason } = race
  return [
    `Race ${id}: ${textOfCode(RACE_STATE_TEXT, state)}.`,
    ...reasonLines(reason, ''),
    ...(isRaceOpen(race) ? [`Follow it with: quirky loop races ${loopId}`] : [])
  ].join('\n')
}

/** What a race will hold until each worker is done, so nobody buys more than they meant to. */
export function formatRaceStart(race: LoopRaceView, loop: Pick<LoopSnapshot, 'config'>): string {
  const { approaches, waves, workerCostUsd } = race.config
  const { activeMs } = raceWorkerShare(loop.config, race.config)
  const cost = workerCostUsd === null ? '' : ` and ${formatDollars(workerCostUsd)}`
  return [
    formatRaceChange(race),
    `Holds ${formatMinutes(activeMs)}${cost}, checks included, for each of ${approaches.length} workers, in ${plural(waves, 'wave')}. An agent can go over its cost before Quirky sees it.`
  ].join('\n')
}

type RacedLoop = Pick<LoopSnapshot, 'race'>

/** The race for `loop list`; nothing once it is over. */
export function racingText({ race }: RacedLoop): string | null {
  if (!race || !isRaceOpen(race)) {
    return null
  }
  return race.state === 'running'
    ? `racing ${race.workers.total} approaches`
    : `race: ${textOfCode(RACE_STATE_TEXT, race.state)}`
}

/** The latest race for `loop show`; nothing for a loop that never raced. */
export function formatLatestRace({ id, race }: RacedLoop & Pick<LoopSnapshot, 'id'>): string[] {
  if (!race) {
    return []
  }
  const { state, workers } = race
  const { total, working } = workers
  const activity =
    state === 'running'
      ? `, ${working} of ${total} working`
      : working > 0
        ? `, ${plural(working, 'worker')} may still be running`
        : ''
  return [
    `${isRaceOpen(race) ? 'Race' : 'Last race'}: ${textOfCode(RACE_STATE_TEXT, state)}${activity}. See it with: quirky loop races ${id}`
  ]
}
