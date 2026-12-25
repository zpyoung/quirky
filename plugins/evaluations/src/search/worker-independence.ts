import type { JsonValue } from '../evidence/canonical-digest'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { Send } from '../records/evaluation-records'
import { developmentScoreSchema } from './development-score'
import type { OpenWork } from './search-run'
import { scoredAttempts } from './search-state'

/** An agent can't judge the search that it works for, whichever of its names it uses. */
export function isJudgedByWorker(sends: readonly Send[], score: JsonValue): boolean {
  const parsed = developmentScoreSchema.safeParse(score)
  return (
    parsed.success &&
    sends.some(({ kind, reference }) => kind === 'draft' && reference === parsed.data.evaluator.id)
  )
}

/** Every draft needs a session of its own, and one that scored has seen the cases and labels. */
export function sessionProblem(
  { state, sends, send, attempt }: OpenWork,
  reference: string
): DecisionReason | null {
  if (send.kind !== 'draft') {
    return null
  }
  const evaluators = [state.baselineScore, ...scoredAttempts(state).map(({ score }) => score)]
  const known = sends.find(
    (row) => row.operationId !== send.operationId && row.reference === reference
  )
  return known?.kind === 'score' || evaluators.some(({ evaluator }) => evaluator.id === reference)
    ? decisionReason('worker_is_evaluator', attempt.attemptId)
    : known
      ? decisionReason('worker_session_reused', attempt.attemptId)
      : null
}
