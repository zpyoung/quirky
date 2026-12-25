import type { AdaptiveIterationDetail } from '../../shared/fork-loops/adaptive-iteration-detail'
import type { IterationDetail } from '../../shared/fork-loops/api'
import type { LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import { withoutAssessorWords } from './adaptive-iteration-details'
import type { StoredIteration, StoredLoop } from './loop-database'
import type { LoopHandoffRecord } from './loop-handoff-records'
import type { LoopRefereeAdvice } from './loop-referee-records'
import { finishedIterationOf } from './loop-snapshot'

function manifestOf(
  handoffs: readonly LoopHandoffRecord[],
  { n, attempt }: LoopAttempt
): Pick<IterationDetail, 'handoff'> {
  const record = handoffs.find((entry) => entry.n === n && entry.attempt === attempt)
  return record ? { handoff: record.manifest } : {}
}

function adviceOf(
  advice: readonly LoopRefereeAdvice[],
  { n, attempt }: LoopAttempt
): Pick<IterationDetail, 'referee'> {
  const latest = advice.findLast((entry) => entry.n === n && entry.attempt === attempt)
  return latest ? { referee: latest.record } : {}
}

/** What each finished iteration did, inherited and led to. */
export function finishedIterationsOf(
  loop: StoredLoop,
  {
    rows,
    isOwnAgent,
    goals,
    handoffs,
    advice
  }: {
    rows: readonly StoredIteration[]
    isOwnAgent: boolean
    /** By `n.attempt`. */
    goals: ReadonlyMap<string, AdaptiveIterationDetail> | undefined
    handoffs: readonly LoopHandoffRecord[]
    advice: readonly LoopRefereeAdvice[]
  }
): IterationDetail[] {
  return rows.flatMap((row) => {
    const goal = goals?.get(`${row.n}.${row.attempt}`)
    const shown = goal && isOwnAgent ? withoutAssessorWords(goal) : goal
    const finished = finishedIterationOf(row, shown, loop.config)
    return finished ? { ...finished, ...manifestOf(handoffs, row), ...adviceOf(advice, row) } : []
  })
}
