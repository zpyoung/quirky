import type { MeasurementRelation } from '../../../../packages/plugin-sdk/objective-comparison'
import { unmetConstraints } from '../../../../shared/fork-loops/adaptive-assessment'
import {
  raceMetrics,
  type AdaptiveLoopConfig
} from '../../../../shared/fork-loops/adaptive-objective'
import type { UnmetItem } from '../../../../shared/fork-loops/adaptive-observation'
import { checkpointMeasures } from '../../../../shared/fork-loops/loop-checkpoint-measures'
import type { RaceMeasurement } from '../../../../shared/fork-loops/loop-race'
import { raceDelta, type RaceDelta } from '../../../../shared/fork-loops/loop-race-comparison'
import {
  checkpointCandidate,
  resultRules
} from '../../../../shared/fork-loops/loop-result-comparison'
import { measuredName } from './loop-result-text'

export type RaceMetricChange = {
  id: string
  name: string
  unit: string
  from: number | null
  to: number | null
  relation: MeasurementRelation
}

// the host has said which files these are; here they only have to count as known
const KNOWN_FILES = 'race-result'

/** Whether both were measured for the goal the loop has now, so its names and rules fit them. */
export function isOfGoal(revision: number | undefined, measured: RaceMeasurement): boolean {
  return measured.observations.every(({ objectiveRevision }) => objectiveRevision === revision)
}

/** A result against the start, metric by metric, by the rules the host picks a result with. */
export function raceChanges(
  adaptive: AdaptiveLoopConfig,
  start: RaceMeasurement,
  result: RaceMeasurement
): RaceMetricChange[] {
  const metrics = raceMetrics(adaptive.objective)
  const objective = { revision: 1, since: {} }
  const rules = resultRules(adaptive, objective, null, metrics)
  if (!rules) {
    return []
  }
  const candidateOf = ({ observations, doubts }: RaceMeasurement) => {
    const measures = checkpointMeasures(
      adaptive,
      observations,
      { input: KNOWN_FILES, protectedPathHits: [], uncheckedAttempt: false },
      metrics
    )
    return checkpointCandidate(
      rules,
      {
        seq: 1,
        parentSeq: null,
        objectiveRevision: objective.revision,
        contents: null,
        measures: measures && { ...measures, doubts, sameFilesAs: null, spendingIsKnown: false },
        unmet: [],
        withdrawnReason: null,
        files: 'kept'
      },
      objective
    )
  }
  return namedChanges(
    adaptive,
    raceDelta(rules.comparison, candidateOf(start), candidateOf(result))
  )
}

export function namedChanges(adaptive: AdaptiveLoopConfig, delta: RaceDelta): RaceMetricChange[] {
  const units = new Map(raceMetrics(adaptive.objective).map(({ id, unit }) => [id, unit]))
  return delta.map((metric) => ({
    ...metric,
    name: measuredName(adaptive, metric.id),
    unit: units.get(metric.id) ?? ''
  }))
}

/** The rules a result breaks, and those nobody could check. */
export function brokenRules(
  adaptive: AdaptiveLoopConfig,
  { observations }: RaceMeasurement
): UnmetItem[] {
  return unmetConstraints(
    { iteration: null, input: KNOWN_FILES, observations },
    adaptive.constraints ?? []
  )
}
