import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { UnitRange } from '../evidence/unit-range'
import type { Deployment } from './deployment-record'
import { compareGroups } from './task-evidence'

/** Above this only the smallest margins stay open, and the check would just cost memory. */
const LARGEST_CHECKED_SAMPLE = 100_000

/** Asks the live comparison itself: would two flawless arms of the minimum size be enough? */
export function sampleAdvisories(deployment: Deployment): DecisionReason[] {
  const { metrics, minimumUnitsPerArm, confidence } = deployment
  const size = Math.min(minimumUnitsPerArm, LARGEST_CHECKED_SAMPLE)
  return metrics.flatMap((metric) => {
    const { id, category, range, direction } = metric
    if (category !== 'quality' || range === null) {
      return []
    }
    const best = direction === 'maximize' ? range.max : range.min
    const flawless = Array.from({ length: size }, (): UnitRange => ({ low: best, high: best }))
    const { effect } = compareGroups({
      metric,
      confidence,
      candidate: flawless,
      baseline: flawless,
      evidence: []
    })
    return effect.noWorse ? [] : [decisionReason('underpowered', id)]
  })
}
