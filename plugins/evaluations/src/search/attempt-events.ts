import { canonicalDigest, type JsonValue } from '../evidence/canonical-digest'
import {
  decisionReason,
  isSameActor,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { rankCandidates, targetRelation } from './candidate-retention'
import { developmentScoreSchema, scoreProblems } from './search-score'
import { isReadableJson, validateDraft } from './draft-validation'
import {
  abandonAttempt,
  applyBudget,
  draftOperationId,
  finishOperation,
  operationState,
  releaseUnsent,
  reserveDraft,
  scoreOperation,
  scoreOperationId,
  type BudgetStep,
  type OperationUsage
} from './search-budget'
import {
  accept,
  refuse,
  refuseBudget,
  replay,
  type SearchFold,
  type SearchInputs
} from './search-outcome'
import {
  attemptsInOrder,
  candidateDigestOf,
  findAttempt,
  isActive,
  scoredAttempts,
  withAttempt,
  type SearchAttempt,
  type SearchState
} from './search-state'

export type DeliveredDraft = {
  draft: JsonValue
  artifact: JsonValue
  /** Digests measured where the draft was made, never the worker's own claim. */
  protectedInputs: Readonly<Record<string, string>>
}

export type AttemptEvent =
  /** Send the draft to `worker` only when the answer is `ok`. */
  | { type: 'dispatch-draft'; attemptId: string; worker: Actor; scratchId: string; now: number }
  | (DeliveredDraft & {
      type: 'record-draft'
      attemptId: string
      usage: OperationUsage
      now: number
    })
  | { type: 'reserve-score'; attemptId: string; now: number }
  | { type: 'dispatch-score'; attemptId: string; now: number }
  | {
      type: 'record-score'
      attemptId: string
      score: JsonValue
      usage: OperationUsage
      now: number
    }
  | {
      type: 'end-attempt'
      attemptId: string
      /**
       * `unavailable` says that the request wasn't taken, and nothing about the attempt. After
       * `no-score` the same draft may be checked again.
       */
      ending: 'failed' | 'cancelled' | 'not-sent' | 'unavailable' | 'no-score'
      /** Only when `ending` doesn't say it all. */
      reason?: DecisionReason
      usage: OperationUsage
      now: number
    }
  | { type: 'expire-lease'; attemptId: string; now: number }

type Handler<Type extends AttemptEvent['type']> = (
  inputs: SearchInputs,
  state: SearchState,
  attempt: SearchAttempt,
  event: Extract<AttemptEvent, { type: Type }>
) => SearchFold

/** Ends an attempt that reached a worker, and counts it towards `no_progress`. */
export function discardAttempt(
  state: SearchState,
  attempt: SearchAttempt,
  reasons: DecisionReason[]
): SearchState {
  return {
    ...withAttempt(state, {
      ...attempt,
      state: 'discarded',
      standing: null,
      leaseExpiresAt: null,
      reasons
    }),
    attemptsSinceProgress: state.attemptsSinceProgress + 1
  }
}

/** Nobody judged the draft, so it says nothing about progress. */
function discardUnscored(
  state: SearchState,
  attempt: SearchAttempt,
  reasons: DecisionReason[]
): SearchState {
  const { attemptsSinceProgress } = state
  return { ...discardAttempt(state, attempt, reasons), attemptsSinceProgress }
}

const leaseEnd = (inputs: SearchInputs, state: SearchState, now: number): number =>
  Math.min(now + state.policy.leaseMs, inputs.objective.limits.deadlineAt)

const dispatchDraft: Handler<'dispatch-draft'> = (inputs, state, attempt, event) => {
  const { worker, scratchId, now } = event
  if (state.phase !== 'searching') {
    return refuse(state, 'search_ended', state.phase)
  }
  if (attempt.state !== 'reserved') {
    return refuse(state, 'draft_already_sent', attempt.attemptId)
  }
  const others = attemptsInOrder(state)
  if (others.some((other) => other.worker && isSameActor(other.worker, worker))) {
    return refuse(state, 'worker_session_reused', worker.id)
  }
  // an evaluator has seen the cases and their labels
  const evaluators = [state.baselineScore, ...others.flatMap(({ score }) => score ?? [])]
  if (evaluators.some(({ evaluator }) => isSameActor(evaluator, worker))) {
    return refuse(state, 'worker_is_evaluator', worker.id)
  }
  if (others.some((other) => other.scratchId === scratchId)) {
    return refuse(state, 'scratch_space_reused', scratchId)
  }
  const sent = applyBudget(state.budget, [
    { type: 'dispatch', opId: draftOperationId(attempt), now }
  ])
  return sent.ok
    ? accept({
        ...withAttempt(state, {
          ...attempt,
          state: 'drafting',
          worker,
          scratchId,
          leaseExpiresAt: leaseEnd(inputs, state, now)
        }),
        budget: sent.budget
      })
    : refuseBudget(state, sent.refusal)
}

/** Null when it can't be read, and so can't be stored either. */
export function draftDigestOf(delivered: DeliveredDraft): string | null {
  const { draft, artifact, protectedInputs } = delivered
  const parts = [draft, artifact, protectedInputs]
  return parts.every(isReadableJson) ? canonicalDigest('search-draft', parts) : null
}

const recordDraft: Handler<'record-draft'> = (inputs, state, attempt, event) => {
  const { draft, artifact, protectedInputs, usage } = event
  const readableDigest = draftDigestOf(event)
  const draftDigest = readableDigest ?? canonicalDigest('unreadable-draft', attempt.attemptId)
  if (attempt.draftDigest !== null) {
    return attempt.draftDigest === draftDigest
      ? replay(state)
      : refuse(state, 'draft_conflict', attempt.attemptId)
  }
  const isLate = attempt.state === 'uncertain'
  if (attempt.state !== 'drafting' && !isLate) {
    return refuse(state, 'draft_not_expected', attempt.state)
  }
  const ended = finishOperation(state.budget, draftOperationId(attempt), usage)
  if (!ended.ok) {
    return refuseBudget(state, ended.refusal)
  }
  const paid = { ...state, budget: releaseUnsent(ended.budget, attempt.attemptId) }
  const delivered = { ...attempt, draftDigest, isLate, leaseExpiresAt: null }
  if (state.phase !== 'searching') {
    const reasons = [decisionReason('result_after_stop', attempt.attemptId)]
    return accept(discardAttempt(paid, delivered, reasons), reasons)
  }
  if (readableDigest === null) {
    const reasons = [decisionReason('draft_unreadable', attempt.attemptId)]
    return accept(discardAttempt(paid, delivered, reasons), reasons)
  }
  const validation = validateDraft({
    objective: inputs.objective,
    baselineArtifact: inputs.baselineArtifact,
    digestArtifact: inputs.digestArtifact,
    draftArtifact: artifact,
    draft,
    protectedInputs,
    seen: attemptsInOrder(state).flatMap((other) => {
      const digest = other.state === 'discarded' ? null : candidateDigestOf(other)
      return digest === null ? [] : [{ attemptId: other.attemptId, digest }]
    })
  })
  return validation.ok
    ? accept(
        withAttempt(paid, {
          ...delivered,
          state: 'drafted',
          candidate: validation.candidate,
          changes: validation.changes
        })
      )
    : accept(discardAttempt(paid, delivered, validation.reasons), validation.reasons)
}

const reserveScore: Handler<'reserve-score'> = (_inputs, state, attempt, { now }) => {
  if (attempt.state === 'scoring') {
    return replay(state)
  }
  if (attempt.state !== 'drafted') {
    return refuse(state, 'score_not_expected', attempt.state)
  }
  // the scoring reserve is sized for work on time, so a late draft may not use it up first
  if (attempt.isLate && attemptsInOrder(state).some((other) => isActive(other) && !other.isLate)) {
    return refuse(state, 'late_draft_waits', attempt.attemptId)
  }
  const reserved = applyBudget(state.budget, [
    { type: 'reserve', operation: scoreOperation(state.policy, attempt), now }
  ])
  return reserved.ok
    ? accept({
        ...withAttempt(state, { ...attempt, state: 'scoring' }),
        budget: reserved.budget
      })
    : refuseBudget(state, reserved.refusal)
}

const dispatchScore: Handler<'dispatch-score'> = (inputs, state, attempt, { now }) => {
  if (attempt.state !== 'scoring') {
    return refuse(state, 'score_not_expected', attempt.state)
  }
  const sent = applyBudget(state.budget, [
    { type: 'dispatch', opId: scoreOperationId(attempt), now }
  ])
  return sent.ok
    ? accept({
        ...withAttempt(state, { ...attempt, leaseExpiresAt: leaseEnd(inputs, state, now) }),
        budget: sent.budget
      })
    : refuseBudget(state, sent.refusal)
}

/** Judges every scored attempt again, because one new result can change how the others stand. */
function rerank({ objective }: SearchInputs, state: SearchState): SearchState {
  const ranking = rankCandidates(objective, state.baselineScore, scoredAttempts(state))
  const attempts = { ...state.attempts }
  for (const [attemptId, { standing, reasons }] of ranking.candidates) {
    attempts[attemptId] = { ...attempts[attemptId], standing, reasons }
  }
  const best = ranking.bestAttemptId === null ? null : attempts[ranking.bestAttemptId].score
  const previous = state.bestAttemptId === null ? null : attempts[state.bestAttemptId].score
  const isProgress =
    best !== null &&
    (previous === null || targetRelation(objective, best, previous).relation === 'better')
  return {
    ...state,
    attempts,
    bestAttemptId: ranking.bestAttemptId,
    attemptsSinceProgress: isProgress ? 0 : state.attemptsSinceProgress + 1
  }
}

const recordScore: Handler<'record-score'> = (inputs, state, attempt, event) => {
  const parsed = developmentScoreSchema.safeParse(event.score)
  if (!parsed.success) {
    return refuse(state, 'score_malformed', attempt.attemptId)
  }
  const score = parsed.data
  if (attempt.score) {
    return canonicalDigest('search-score', attempt.score) === canonicalDigest('search-score', score)
      ? replay(state)
      : refuse(state, 'score_conflict', attempt.attemptId)
  }
  const opId = scoreOperationId(attempt)
  const candidateDigest = candidateDigestOf(attempt)
  const isLate = attempt.state === 'uncertain'
  const isExpected =
    isLate || (attempt.state === 'scoring' && operationState(state.budget, opId) === 'dispatched')
  if (!isExpected || candidateDigest === null) {
    return refuse(state, 'score_not_expected', attempt.state)
  }
  const workers = attemptsInOrder(state).flatMap(({ worker }) => worker ?? [])
  const problems = scoreProblems(
    inputs.objective,
    { attemptId: attempt.attemptId, candidateDigest, workers },
    score
  )
  if (score.nature !== state.baselineScore.nature) {
    problems.push(decisionReason('nature_differs_from_baseline', score.nature))
  }
  if (problems.length > 0) {
    return { state, outcome: { ok: false, reasons: problems } }
  }
  const ended = finishOperation(state.budget, opId, event.usage)
  if (!ended.ok) {
    return refuseBudget(state, ended.refusal)
  }
  const paid = { ...state, budget: ended.budget }
  const finished = {
    ...attempt,
    score,
    leaseExpiresAt: null,
    isLate: attempt.isLate || isLate
  }
  if (state.phase === 'frozen' || state.phase === 'empty') {
    const reasons = [
      decisionReason(
        'result_after_freeze',
        attempt.attemptId,
        score.evidence.map(({ id }) => id)
      )
    ]
    return accept(discardAttempt(paid, finished, reasons), reasons)
  }
  return accept(rerank(inputs, withAttempt(paid, { ...finished, state: 'scored' })))
}

const UNSPENT: OperationUsage = {
  costMicros: 0,
  quality: 'reported',
  activeMs: 0,
  isFinal: true
}

function releaseRefused(state: SearchState, opId: string): BudgetStep {
  // the budget releases nothing after a lease, but it can settle at zero
  return operationState(state.budget, opId) === 'uncertain'
    ? finishOperation(state.budget, opId, UNSPENT)
    : applyBudget(state.budget, [{ type: 'release', opId, proof: 'not-sent' }])
}

function endOperation(state: SearchState, opId: string, usage: OperationUsage): BudgetStep {
  return operationState(state.budget, opId) === 'reserved'
    ? applyBudget(state.budget, [{ type: 'release', opId }])
    : finishOperation(state.budget, opId, usage)
}

/** The same attempt goes back in line under another try, because a try can be refused only once. */
function requeueDraft(state: SearchState, attempt: SearchAttempt, now: number): SearchState | null {
  const again: SearchAttempt = {
    ...attempt,
    state: 'reserved',
    draftTry: attempt.draftTry + 1,
    worker: null,
    scratchId: null,
    leaseExpiresAt: null
  }
  const reserved = reserveDraft(state.budget, state.policy, again, state.searchId, now)
  return reserved.ok ? { ...withAttempt(state, again), budget: reserved.budget } : null
}

const UNSCORED_DRAFT = {
  failed: 'draft_failed',
  cancelled: 'draft_cancelled',
  'not-sent': 'draft_not_sent',
  unavailable: 'draft_unavailable',
  'no-score': 'draft_no_score'
}

const endAttempt: Handler<'end-attempt'> = (_inputs, state, attempt, event) => {
  const { ending, usage, now } = event
  const isUnsent = ending === 'not-sent' || ending === 'unavailable'
  const canCheckAgain = isUnsent || ending === 'no-score'
  const isRepeatedRelease =
    (attempt.state === 'drafted' && canCheckAgain) ||
    (attempt.state === 'reserved' && ending === 'unavailable')
  if (attempt.state === 'discarded' || attempt.state === 'cancelled' || isRepeatedRelease) {
    return replay(state)
  }
  if (attempt.state === 'scored') {
    return refuse(state, 'attempt_already_scored', attempt.attemptId)
  }
  const isCheck = attempt.candidate !== null
  const reasons = [
    event.reason ??
      decisionReason(isCheck ? 'draft_not_scored' : UNSCORED_DRAFT[ending], attempt.attemptId)
  ]
  if (attempt.state === 'drafted') {
    return accept(discardUnscored(state, attempt, reasons), reasons)
  }
  const opId = isCheck ? scoreOperationId(attempt) : draftOperationId(attempt)
  const ended = isUnsent ? releaseRefused(state, opId) : endOperation(state, opId, usage)
  if (!ended.ok) {
    return refuseBudget(state, ended.refusal)
  }
  const paid = { ...state, budget: releaseUnsent(ended.budget, attempt.attemptId) }
  const wasSent = attempt.state !== 'reserved' && !isUnsent
  if (isCheck && canCheckAgain && (state.phase === 'searching' || state.phase === 'stopping')) {
    return accept(
      withAttempt(paid, {
        ...attempt,
        state: 'drafted',
        scoreTry: attempt.scoreTry + 1,
        leaseExpiresAt: null
      }),
      reasons
    )
  }
  const requeued =
    ending === 'unavailable' && attempt.state === 'drafting' && state.phase === 'searching'
      ? requeueDraft(paid, attempt, now)
      : null
  if (requeued) {
    return accept(requeued, reasons)
  }
  if (isCheck) {
    return accept(discardUnscored(paid, attempt, reasons), reasons)
  }
  return accept(
    wasSent
      ? discardAttempt(paid, attempt, reasons)
      : withAttempt(paid, { ...attempt, state: 'cancelled', leaseExpiresAt: null, reasons }),
    reasons
  )
}

const expireLease: Handler<'expire-lease'> = (_inputs, state, attempt, { now }) => {
  if (attempt.state === 'uncertain') {
    return replay(state)
  }
  if (attempt.leaseExpiresAt === null || now < attempt.leaseExpiresAt) {
    return refuse(state, 'lease_not_expired', attempt.attemptId)
  }
  const ended = abandonAttempt(state.budget, attempt.attemptId)
  return ended.ok
    ? accept({
        ...withAttempt(state, {
          ...attempt,
          state: 'uncertain',
          leaseExpiresAt: null,
          reasons: [decisionReason('lease_expired', attempt.attemptId)]
        }),
        budget: ended.budget
      })
    : refuseBudget(state, ended.refusal)
}

export function foldAttempt(
  inputs: SearchInputs,
  state: SearchState,
  event: AttemptEvent
): SearchFold {
  const attempt = findAttempt(state, event.attemptId)
  if (!attempt) {
    return refuse(state, 'attempt_unknown', event.attemptId)
  }
  switch (event.type) {
    case 'dispatch-draft':
      return dispatchDraft(inputs, state, attempt, event)
    case 'record-draft':
      return recordDraft(inputs, state, attempt, event)
    case 'reserve-score':
      return reserveScore(inputs, state, attempt, event)
    case 'dispatch-score':
      return dispatchScore(inputs, state, attempt, event)
    case 'record-score':
      return recordScore(inputs, state, attempt, event)
    case 'end-attempt':
      return endAttempt(inputs, state, attempt, event)
    case 'expire-lease':
      return expireLease(inputs, state, attempt, event)
  }
}
