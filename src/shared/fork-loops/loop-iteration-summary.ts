import type { CheckOutcome, DiffStats, EvaluatorVerdict, IterationSummary } from './loop-types'

type RecordedIteration = Pick<
  IterationSummary,
  'n' | 'attempt' | 'startedAt' | 'endedAt' | 'endReason' | 'costUsd'
> & {
  check: CheckOutcome | null
  evaluator: EvaluatorVerdict | null
  diff: DiffStats | null
}

/** The short form of an iteration, the same from the host's row and from the detail it sends. */
export function iterationSummaryOf({
  n,
  attempt,
  startedAt,
  endedAt,
  endReason,
  check,
  evaluator,
  diff,
  costUsd
}: RecordedIteration): IterationSummary {
  return {
    n,
    attempt,
    startedAt,
    endedAt,
    endReason,
    checkPass: check?.pass ?? null,
    evaluatorVerdict: evaluator?.verdict ?? null,
    added: diff?.added ?? null,
    removed: diff?.removed ?? null,
    costUsd
  }
}
