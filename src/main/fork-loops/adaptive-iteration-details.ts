import {
  redactObjectiveExplanation,
  redactObservationValue,
  type AdaptiveIterationDetail
} from '../../shared/fork-loops/adaptive-iteration-detail'
import type { LoopRestoreRecords } from './loop-applied-restores'
import type { StoredLoop } from './loop-database'
import { DECISIONS_KEPT } from './loop-objective-records'
import type { LoopRubricAssessor } from './loop-rubric-assessor'
import type { LoopStore } from './loop-store'

type AdaptiveIterationDetailsDeps = {
  store: Pick<LoopStore, 'listObservations' | 'listDecisions'>
  judgments: LoopRubricAssessor['judgments']
  restores?: LoopRestoreRecords
}

function iterationKey({ n, attempt }: { n: number; attempt: number }): string {
  return `${n}.${attempt}`
}

/** Details of an adaptive loop's iterations by `n.attempt`. */
export function createAdaptiveIterationDetails({
  store,
  judgments,
  restores
}: AdaptiveIterationDetailsDeps): (
  loop: StoredLoop
) => ReadonlyMap<string, AdaptiveIterationDetail> {
  return (loop) => {
    const details = new Map<string, AdaptiveIterationDetail>()
    const detailOf = (key: string): AdaptiveIterationDetail => {
      const found = details.get(key) ?? { observations: [], decision: null }
      details.set(key, found)
      return found
    }
    // measured after files were put back, so it says nothing about the iteration they replaced
    const restoredAt = new Map<string, number>()
    for (const { state, iteration, at } of restores?.listRestores(loop.id) ?? []) {
      if (state === 'applied' && iteration && !restoredAt.has(iterationKey(iteration))) {
        restoredAt.set(iterationKey(iteration), at)
      }
    }
    const describes = (key: string, at: number): boolean => at < (restoredAt.get(key) ?? Infinity)
    for (const observation of store.listObservations(loop.id)) {
      if (observation.iteration && describes(iterationKey(observation.iteration), observation.at)) {
        const { seq, at, signalId, objectiveRevision, value, reliability, source } = observation
        detailOf(iterationKey(observation.iteration)).observations.push({
          seq,
          at,
          signalId,
          objectiveRevision,
          value: redactObservationValue(value),
          reliability,
          source
        })
      }
    }
    // oldest first, so the last decision about an iteration is the one that stays
    for (const { at, explanation, basis } of store.listDecisions(loop.id, DECISIONS_KEPT)) {
      if (basis.iterationsThrough && describes(iterationKey(basis.iterationsThrough), at)) {
        const detail = detailOf(iterationKey(basis.iterationsThrough))
        // no scope means between queue items: it takes the next one and judges nothing
        if (detail.decision && explanation.scope === null) {
          continue
        }
        detail.decision = { at, explanation: redactObjectiveExplanation(explanation) }
        detail.recommendation = basis.budget?.allocation
      }
    }
    for (const [key, views] of judgments(loop.id)) {
      const own = views.filter(({ at }) => describes(key, at))
      if (own.length > 0) {
        detailOf(key).judgments = own
      }
    }
    return details
  }
}

/** For the loop's own agent, which could otherwise write to please the assessor. */
export function withoutAssessorWords(detail: AdaptiveIterationDetail): AdaptiveIterationDetail {
  return detail.judgments
    ? {
        ...detail,
        judgments: detail.judgments.map((judgment) => ({
          ...judgment,
          criteria: judgment.criteria.map((criterion) => ({
            ...criterion,
            score: null,
            rationale: null,
            evidence: []
          })),
          ...(judgment.comparison ? { comparison: { ...judgment.comparison, criteria: [] } } : {})
        }))
      }
    : detail
}
