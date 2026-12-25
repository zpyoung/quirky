import { compareMeasurements } from '@quirky/plugin-sdk/objective-comparison'
import { canonicalDigest } from '../evidence/canonical-digest'
import { configurationDigest, toSdkMetric } from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'
import { rankCandidates } from './candidate-retention'
import { searchTarget, type DevelopmentScore } from './development-score'
import { searchStopReason } from './search-stopping'
import {
  attemptsInOrder,
  isActive,
  scoredAttempts,
  type PlannedAttempt,
  type SearchState
} from './search-state'

const laneIds = ({ policy }: SearchState): string[] =>
  Array.from({ length: policy.workers }, (_, index) => `lane-${index + 1}`)

/** Only targets past what the parent already measured in development are worth reaching for. */
function nextStretchTarget(
  objective: SearchObjective,
  state: SearchState,
  parent: DevelopmentScore,
  turn: number
): number | null {
  const target = searchTarget(objective)
  const { measurements } = parent.result
  const measured = Object.hasOwn(measurements, target.id) ? measurements[target.id] : null
  if (!measured) {
    return null
  }
  const current = { ...measured, uncertainty: null }
  const beyond = state.policy.stretchTargets.filter(
    (value) =>
      compareMeasurements(toSdkMetric(target), { ...current, value }, current).relation === 'better'
  )
  return beyond.length === 0 ? null : beyond[turn % beyond.length]
}

/** Null when the lane has work. IDs and seeds leave out the objective, so they carry nothing of it. */
export function planLane(
  objective: SearchObjective,
  state: SearchState,
  laneId: string
): PlannedAttempt | null {
  const laneIndex = laneIds(state).indexOf(laneId)
  const earlier = attemptsInOrder(state).filter((attempt) => attempt.laneId === laneId)
  if (laneIndex === -1 || earlier.some((attempt) => isActive(attempt) && !attempt.isLate)) {
    return null
  }
  const verified = scoredAttempts(state)
  const parentAttemptId =
    state.policy.lineage === 'share-verified'
      ? state.bestAttemptId
      : rankCandidates(
          objective,
          state.baselineScore,
          verified.filter((attempt) => attempt.laneId === laneId)
        ).bestAttemptId
  const parent =
    verified.find(({ attemptId }) => attemptId === parentAttemptId)?.score ?? state.baselineScore
  const laneOrdinal = earlier.length
  const identity = [state.searchId, laneId, laneOrdinal]
  const turn = laneIndex + laneOrdinal
  const { models, seed } = state.policy
  return {
    attemptId: `attempt_${canonicalDigest('search-attempt', identity).slice(0, 32)}`,
    laneId,
    laneOrdinal,
    parentAttemptId,
    parentDigest: parentAttemptId
      ? parent.candidateDigest
      : configurationDigest(objective.baseline.configuration),
    model: models[turn % models.length],
    seed: canonicalDigest('search-seed', [seed, ...identity]).slice(0, 32),
    stretchTarget: nextStretchTarget(objective, state, parent, turn)
  }
}

/** One plan per free lane. The budget decides at the fold which of them may start. */
export function planDispatch(
  objective: SearchObjective,
  state: SearchState,
  now: number
): PlannedAttempt[] {
  return state.phase !== 'searching' || searchStopReason(objective, state, now)
    ? []
    : laneIds(state).flatMap((laneId) => planLane(objective, state, laneId) ?? [])
}
