import type { LoopObservation } from './adaptive-observation'
import { raceOf } from './adaptive-loop.test-fixture'
import type { LoopRaceView, RaceMeasurement, RaceWorkerView } from './loop-race'

const at = 1_000
const command = 'pnpm test parser'

function reading(
  signalId: string,
  seq: number,
  value: LoopObservation['value'],
  kind: 'command' | 'metric'
): LoopObservation {
  return {
    seq,
    round: seq,
    at,
    iteration: null,
    scope: 'race',
    objectiveRevision: 1,
    signalId,
    source: { kind, subject: command },
    input: 'files-1',
    value,
    reliability: 'deterministic',
    evidence: [],
    outputTail: null
  }
}

/** What the host measured for a goal that asks for the check `check-1`. */
export function checkedMeasurement(
  outcome: 'passed' | 'failed' | 'unavailable',
  overrides: Partial<LoopObservation> = {}
): RaceMeasurement {
  const value: LoopObservation['value'] =
    outcome === 'unavailable'
      ? { kind: 'unknown', reason: 'the command timed out' }
      : { kind: outcome === 'passed' ? 'pass' : 'fail' }
  return {
    observations: [{ ...reading('check-1', 1, value, 'command'), ...overrides }],
    doubts: [],
    elapsedMs: 1_000
  }
}

/** Two equal readings of one metric, as an Improve goal takes them. */
export function measuredNumber(value: number, unit: string): RaceMeasurement {
  return {
    observations: [1, 2].map((seq) =>
      reading('metric', seq, { kind: 'reading', value, unit }, 'metric')
    ),
    doubts: [],
    elapsedMs: 1_000
  }
}

/** A worker that finished and was checked. */
export function raceWorker(lane: number, overrides: Partial<RaceWorkerView> = {}): RaceWorkerView {
  return {
    lane,
    wave: 1,
    opId: `race-1:${lane}`,
    state: 'checked',
    reason: null,
    asked: { agent: 'claude', model: null, effort: null, hint: null },
    ran: {
      agent: 'claude',
      model: 'opus',
      effort: null,
      worktreeId: `repo::/race-${lane}`,
      paneKey: `pane-${lane}`,
      ptyId: null,
      sessionId: null
    },
    parent: 1,
    candidate: lane + 1,
    duplicateOf: null,
    measured: null,
    standing: null,
    startedAt: at,
    endedAt: at + 60_000,
    activeMs: 60_000,
    cost: { usd: 0.5, heldUsd: 0, quality: 'reported' },
    ...overrides
  }
}

/** A race of two workers that both left a good result, which only a person can choose between. */
export function raceView(overrides: Partial<LoopRaceView> = {}): LoopRaceView {
  return {
    id: 'race-1',
    loopId: 'loop-1',
    revision: 7,
    state: 'needs-choice',
    reason: null,
    purpose: 'apply',
    trigger: 'person',
    compareWith: null,
    config: raceOf(2),
    start: { checkpoint: 1, measured: null },
    workers: [raceWorker(1), raceWorker(2)],
    selected: null,
    selectionReason: 'choice_not_authorized',
    alternatives: [2, 3],
    saved: [2, 3],
    gain: null,
    modes: null,
    createdAt: at,
    deadlineAt: null,
    endedAt: null,
    retained: [],
    ...overrides
  }
}
