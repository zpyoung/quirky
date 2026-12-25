import { z } from 'zod'
import { compareCandidates } from '@quirky/plugin-sdk/objective-comparison'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  configurationDigest,
  decisionReason,
  epochMsSchema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import {
  objectiveProblems,
  searchObjectiveDigest,
  searchObjectiveSchema
} from '../evidence/search-objective'
import { discardAttempt, foldAttempt, type AttemptEvent } from './attempt-events'
import {
  BASELINE_ATTEMPT_ID,
  developmentScoreSchema,
  scoreProblems,
  searchComparison,
  toSearchCandidate
} from './development-score'
import { isReadableJson, matchesArtifact } from './draft-validation'
import { planLane } from './parallel-dispatch'
import {
  applyBudget,
  openSearchBudget,
  operationState,
  recordUsage,
  releaseUnsent,
  reserveDraft,
  finishOperation,
  scoreOperationId,
  supportOperation,
  supportOperationId,
  type OperationUsage,
  type SupportKind
} from './search-budget'
import {
  accept,
  refuse,
  refuseBudget,
  replay,
  type SearchFold,
  type SearchInputs
} from './search-outcome'
import { policyProblems, searchPolicySchema } from './search-policy'
import { freezeShortlist } from './shortlist'
import { searchStopReason } from './search-stopping'
import {
  attemptsInOrder,
  findAttempt,
  isActive,
  isHardStop,
  plannedAttemptSchema,
  withAttempt,
  type PlannedAttempt,
  type SearchAttempt,
  type SearchState
} from './search-state'

export type SearchEvent =
  | AttemptEvent
  | { type: 'plan-attempt'; attempt: PlannedAttempt; now: number }
  | { type: 'reserve-support'; attemptId: string; callId: string; kind: SupportKind; now: number }
  /** Make the call only when the answer is `ok`. */
  | { type: 'dispatch-support'; attemptId: string; callId: string; now: number }
  /** Null usage when the call was never made. */
  | {
      type: 'end-support'
      attemptId: string
      callId: string
      usage: OperationUsage | null
      now: number
    }
  | { type: 'record-usage'; operationId: string; usage: OperationUsage; now: number }
  /** Stops the search if one of its rules says so. */
  | { type: 'check-stop'; now: number }
  | { type: 'cancel'; now: number }
  /** The owner restarted: nothing it had sent is known to be running or finished. */
  | { type: 'recover'; now: number }
  | { type: 'freeze'; shortlistId: string; now: number }

/** What goes into the stored state, which could not be loaded again with anything else. */
const storedFieldsSchema = z.looseObject({
  now: epochMsSchema,
  attemptId: tokenSchema.optional(),
  callId: tokenSchema.optional(),
  scratchId: tokenSchema.optional(),
  shortlistId: tokenSchema.optional(),
  worker: actorSchema.optional()
})

type Handler<Type extends SearchEvent['type']> = (
  inputs: SearchInputs,
  state: SearchState,
  event: Extract<SearchEvent, { type: Type }>
) => SearchFold

/** The baseline is scored on the same development cases first, outside this search's budget. */
export function openSearch(
  inputs: SearchInputs,
  opening: { searchId: string; policy: unknown; baselineScore: unknown; now: number }
): { ok: true; state: SearchState } | { ok: false; reasons: DecisionReason[] } {
  const { searchId, now } = opening
  if (!tokenSchema.safeParse(searchId).success || !epochMsSchema.safeParse(now).success) {
    return { ok: false, reasons: [decisionReason('opening_malformed')] }
  }
  if (!isReadableJson(inputs.baselineArtifact)) {
    return { ok: false, reasons: [decisionReason('baseline_artifact_unreadable')] }
  }
  const parsedObjective = searchObjectiveSchema.safeParse(inputs.objective)
  const parsedPolicy = searchPolicySchema.safeParse(opening.policy)
  const parsedScore = developmentScoreSchema.safeParse(opening.baselineScore)
  if (!parsedObjective.success || !parsedPolicy.success || !parsedScore.success) {
    return {
      ok: false,
      reasons: [
        ...(parsedObjective.success ? [] : [decisionReason('objective_malformed')]),
        ...(parsedPolicy.success ? [] : [decisionReason('policy_malformed')]),
        ...(parsedScore.success ? [] : [decisionReason('baseline_score_malformed')])
      ]
    }
  }
  const objective = parsedObjective.data
  const policy = parsedPolicy.data
  const baselineScore = parsedScore.data
  const contradictions = objectiveProblems(objective, now)
  if (contradictions.length > 0) {
    return { ok: false, reasons: contradictions }
  }
  const baselineDigest = configurationDigest(objective.baseline.configuration)
  const reasons = [
    ...policyProblems(objective, policy),
    ...(matchesArtifact(objective.baseline, inputs.baselineArtifact, inputs.digestArtifact)
      ? []
      : [decisionReason('baseline_artifact_mismatch', objective.baseline.id)]),
    ...scoreProblems(
      objective,
      { attemptId: BASELINE_ATTEMPT_ID, candidateDigest: baselineDigest, workers: [] },
      baselineScore
    )
  ]
  const compared = compareCandidates(searchComparison(objective), [
    toSearchCandidate(objective, baselineScore)
  ])
  if (compared.status === 'compared' && compared.rows[0].standing === 'inconclusive') {
    reasons.push(
      ...compared.rows[0].reasons.map(({ code, subject }) =>
        decisionReason('baseline_inconclusive', subject === null ? code : `${code}:${subject}`)
      )
    )
  }
  const budget = openSearchBudget(searchId, objective, policy)
  if (!budget.ok) {
    reasons.push(decisionReason('budget_refused', budget.refusal))
  }
  return reasons.length > 0 || !budget.ok
    ? { ok: false, reasons }
    : {
        ok: true,
        state: {
          version: 1,
          searchId,
          objectiveDigest: searchObjectiveDigest(objective),
          policy,
          phase: 'searching',
          baselineScore,
          attempts: {},
          order: [],
          bestAttemptId: null,
          attemptsSinceProgress: 0,
          budget: budget.budget,
          shortlist: null,
          stopReason: null,
          openedAt: now,
          stoppedAt: null
        }
      }
}

function pinnedFields(attempt: PlannedAttempt): PlannedAttempt {
  return plannedAttemptSchema.strip().parse(attempt)
}

const planAttempt: Handler<'plan-attempt'> = ({ objective }, state, { attempt, now }) => {
  if (!plannedAttemptSchema.safeParse(attempt).success) {
    return refuse(state, 'attempt_malformed')
  }
  const digest = canonicalDigest('planned-attempt', pinnedFields(attempt))
  const existing = findAttempt(state, attempt.attemptId)
  if (existing) {
    return canonicalDigest('planned-attempt', pinnedFields(existing)) === digest
      ? replay(state)
      : refuse(state, 'attempt_conflict', attempt.attemptId)
  }
  if (state.phase !== 'searching') {
    return refuse(state, 'search_ended', state.phase)
  }
  const stopReason = searchStopReason(objective, state, now)
  if (stopReason) {
    return { state, outcome: { ok: false, reasons: [stopReason] } }
  }
  const expected = planLane(objective, state, attempt.laneId)
  if (!expected || canonicalDigest('planned-attempt', expected) !== digest) {
    return refuse(state, 'plan_outdated', attempt.laneId)
  }
  const planned: SearchAttempt = {
    ...expected,
    state: 'reserved',
    draftTry: 0,
    scoreTry: 0,
    worker: null,
    scratchId: null,
    leaseExpiresAt: null,
    draftDigest: null,
    candidate: null,
    changes: [],
    score: null,
    standing: null,
    isLate: false,
    reasons: []
  }
  const reserved = reserveDraft(state.budget, state.policy, planned, state.searchId, now)
  return reserved.ok
    ? accept({
        ...withAttempt(state, planned),
        order: [...state.order, planned.attemptId],
        budget: reserved.budget
      })
    : refuseBudget(state, reserved.refusal)
}

const reserveSupport: Handler<'reserve-support'> = (_inputs, state, event) => {
  const { attemptId, callId, kind, now } = event
  const { support } = state.policy
  const attempt = findAttempt(state, attemptId)
  if (!support) {
    return refuse(state, 'support_not_allowed', kind)
  }
  if (state.phase !== 'searching' || attempt?.state !== 'drafting') {
    return refuse(state, 'support_not_expected', attemptId)
  }
  const opId = supportOperationId(attemptId, callId)
  const calls = Object.values(state.budget.operations).filter(
    ({ state: status, request }) =>
      status !== 'released' && request.opId !== opId && request.opId.includes(':support:')
  )
  const isRunning = ({ state: status }: { state: string }): boolean =>
    status === 'reserved' || status === 'dispatched'
  if (calls.filter(isRunning).length >= support.concurrency) {
    return refuseBudget(state, 'concurrency-limit')
  }
  if (
    calls.filter(({ request }) => request.allowanceId === attemptId).length >=
    support.callsPerAttempt
  ) {
    return refuse(state, 'support_calls_used', attemptId)
  }
  const known = operationState(state.budget, opId)
  if (known === 'released') {
    return refuse(state, 'support_call_released', callId)
  }
  const reserved = applyBudget(state.budget, [
    {
      type: 'reserve',
      operation: supportOperation(state.policy, support.bound, { attemptId, callId, kind }),
      now
    }
  ])
  return !reserved.ok
    ? refuseBudget(state, reserved.refusal)
    : known
      ? replay(state)
      : accept({ ...state, budget: reserved.budget })
}

const dispatchSupport: Handler<'dispatch-support'> = (_inputs, state, event) => {
  if (state.phase !== 'searching' || findAttempt(state, event.attemptId)?.state !== 'drafting') {
    return refuse(state, 'support_not_expected', event.attemptId)
  }
  const sent = applyBudget(state.budget, [
    {
      type: 'dispatch',
      opId: supportOperationId(event.attemptId, event.callId),
      now: event.now
    }
  ])
  return sent.ok ? accept({ ...state, budget: sent.budget }) : refuseBudget(state, sent.refusal)
}

const endSupport: Handler<'end-support'> = (_inputs, state, { attemptId, callId, usage }) => {
  const opId = supportOperationId(attemptId, callId)
  const ended = usage
    ? finishOperation(state.budget, opId, usage)
    : applyBudget(state.budget, [{ type: 'release', opId, proof: 'not-sent' }])
  return ended.ok ? accept({ ...state, budget: ended.budget }) : refuseBudget(state, ended.refusal)
}

const noteUsage: Handler<'record-usage'> = (_inputs, state, { operationId, usage }) => {
  const noted = recordUsage(state.budget, operationId, usage)
  return noted.ok ? accept({ ...state, budget: noted.budget }) : refuseBudget(state, noted.refusal)
}

function beginStop(state: SearchState, stopReason: DecisionReason): SearchState {
  return { ...state, phase: 'stopping', stopReason }
}

/** Gives back unsent work, and is `stopped` only once nothing that was sent can still be running. */
function settleStop(state: SearchState, now: number): SearchState {
  if (state.phase !== 'stopping' || !state.stopReason) {
    return state
  }
  let next = state
  for (const attempt of attemptsInOrder(state)) {
    const reasons = [state.stopReason]
    const isUnsentCheck =
      attempt.state === 'drafted' ||
      (attempt.state === 'scoring' &&
        operationState(state.budget, scoreOperationId(attempt)) === 'reserved')
    const isUnsentDraft = attempt.state === 'reserved'
    if (!isUnsentDraft && !(isUnsentCheck && isHardStop(state))) {
      continue
    }
    const freed = { ...next, budget: releaseUnsent(next.budget, attempt.attemptId) }
    next = isUnsentDraft
      ? withAttempt(freed, { ...attempt, state: 'cancelled', reasons })
      : discardAttempt(freed, attempt, reasons)
  }
  const isRunning =
    attemptsInOrder(next).some(isActive) ||
    Object.values(next.budget.operations).some(({ state: status }) => status === 'dispatched')
  return isRunning ? next : { ...next, phase: 'stopped', stoppedAt: now }
}

const checkStop: Handler<'check-stop'> = ({ objective }, state, { now }) => {
  if (state.phase === 'stopping' && !isHardStop(state) && now >= objective.limits.deadlineAt) {
    // no check may start any more, so a draft still waiting for one would never end
    const passed = decisionReason('deadline_passed')
    return accept(beginStop(state, passed), [passed])
  }
  if (state.phase !== 'searching') {
    return replay(state)
  }
  const reason = searchStopReason(objective, state, now)
  return reason ? accept(beginStop(state, reason), [reason]) : accept(state)
}

const cancelSearch: Handler<'cancel'> = (_inputs, state) => {
  if (state.stopReason?.code === 'cancelled') {
    return replay(state)
  }
  return state.phase === 'searching' || state.phase === 'stopping'
    ? accept(beginStop(state, decisionReason('cancelled', state.searchId)))
    : refuse(state, 'search_ended', state.phase)
}

const recover: Handler<'recover'> = (_inputs, state, { now }) => {
  const recovered = applyBudget(state.budget, [{ type: 'recover' }])
  if (!recovered.ok) {
    return refuseBudget(state, recovered.refusal)
  }
  let next: SearchState = { ...state, budget: recovered.budget }
  const reasons: DecisionReason[] = []
  for (const attempt of attemptsInOrder(state)) {
    if (attempt.state === 'reserved' && state.phase === 'searching') {
      const again = { ...attempt, draftTry: attempt.draftTry + 1 }
      const reserved = reserveDraft(next.budget, state.policy, again, state.searchId, now)
      const reason = reserved.ok ? null : decisionReason('budget_refused', reserved.refusal)
      reasons.push(...(reason ? [reason] : []))
      next = reserved.ok
        ? { ...withAttempt(next, again), budget: reserved.budget }
        : withAttempt(next, { ...again, state: 'cancelled', reasons: reason ? [reason] : [] })
    } else if (attempt.state === 'drafting' || attempt.state === 'scoring') {
      const wasUnsent =
        attempt.state === 'scoring' &&
        operationState(next.budget, scoreOperationId(attempt)) === 'released'
      const reason = decisionReason('restarted_while_running', attempt.attemptId)
      reasons.push(...(wasUnsent ? [] : [reason]))
      next = withAttempt(
        next,
        wasUnsent
          ? { ...attempt, state: 'drafted', scoreTry: attempt.scoreTry + 1 }
          : { ...attempt, state: 'uncertain', leaseExpiresAt: null, reasons: [reason] }
      )
    }
  }
  return accept(next, reasons)
}

const freeze: Handler<'freeze'> = ({ objective }, state, { shortlistId, now }) => {
  if (state.phase === 'empty' || state.shortlist?.id === shortlistId) {
    return replay(state)
  }
  if (state.phase !== 'stopped') {
    return refuse(state, state.shortlist ? 'shortlist_already_frozen' : 'search_not_stopped')
  }
  const frozen = freezeShortlist({ objective, state, id: shortlistId, frozenAt: now })
  const closed = applyBudget(state.budget, [{ type: 'close', allowanceId: state.searchId }])
  if (!closed.ok) {
    return refuseBudget(state, closed.refusal)
  }
  return frozen.ok
    ? accept({ ...state, budget: closed.budget, phase: 'frozen', shortlist: frozen.shortlist })
    : accept({ ...state, budget: closed.budget, phase: 'empty' }, frozen.reasons)
}

function applyEvent(inputs: SearchInputs, state: SearchState, event: SearchEvent): SearchFold {
  switch (event.type) {
    case 'plan-attempt':
      return planAttempt(inputs, state, event)
    case 'reserve-support':
      return reserveSupport(inputs, state, event)
    case 'dispatch-support':
      return dispatchSupport(inputs, state, event)
    case 'end-support':
      return endSupport(inputs, state, event)
    case 'record-usage':
      return noteUsage(inputs, state, event)
    case 'check-stop':
      return checkStop(inputs, state, event)
    case 'cancel':
      return cancelSearch(inputs, state, event)
    case 'recover':
      return recover(inputs, state, event)
    case 'freeze':
      return freeze(inputs, state, event)
    default:
      return foldAttempt(inputs, state, event)
  }
}

/** Load the state, fold one event and store the result in one write transaction. */
export function foldSearch(
  inputs: SearchInputs,
  state: SearchState,
  event: SearchEvent
): SearchFold {
  if (searchObjectiveDigest(inputs.objective) !== state.objectiveDigest) {
    return refuse(state, 'objective_changed', inputs.objective.id)
  }
  if (!storedFieldsSchema.safeParse(event).success) {
    return refuse(state, 'event_malformed', event.type)
  }
  const folded = applyEvent(inputs, state, event)
  return folded.state === state ? folded : { ...folded, state: settleStop(folded.state, event.now) }
}
