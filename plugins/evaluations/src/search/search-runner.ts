import type { JsonValue } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  type DecisionReason
} from '../evidence/evidence-records'
import { shortlistFreezeDigest, type SearchObjective } from '../evidence/search-objective'
import { CALL_WINDOW_MS, isDue } from '../experiments/experiment-run'
import type { EvaluationRecords, Send, StateKey, StoredState } from '../records/evaluation-records'
import { planDispatch } from './parallel-dispatch'
import { isAway } from './refused-requests'
import { assumeNoMoreCost, draftOperationId, NO_USAGE, scoreOperationId } from './search-budget'
import { foldSearch, openSearch } from './search-fold'
import type { SearchOutcome } from './search-outcome'
import { keepsBounds, type SearchPorts, type SearchRequest } from './search-ports'
import {
  artifactFor,
  budgetOperationId,
  canStartChecks,
  changeSearch,
  foldOrThrow,
  isOpenSend,
  isWanted,
  openSearchRun,
  openWork,
  searchKey,
  searchPlanDigest,
  sendOperationId,
  storeSearchPlan,
  workNote,
  type SearchPlan,
  type SearchRun
} from './search-run'
import { sendRequest, settleRequest, type PreparedRequest } from './search-settlement'
import {
  attemptsInOrder,
  searchStateSchema,
  type CancelReason,
  type SearchState
} from './search-state'
import { shortlistCandidates, shortlistDigest } from './shortlist'
import { searchStopReason } from './search-stopping'
import { workerBrief } from './worker-brief'

const SHORTLIST_DOCUMENT = 'shortlist'
const SEND_LIFETIME_MS = 300_000

type OpenRequest = {
  projectKey: string
  operationId: string
  objective: SearchObjective
  baselineArtifact: JsonValue
  policy: unknown
  baselineScore: unknown
}
type OpenedSearch =
  | { ok: true; key: StateKey; digest: string }
  | { ok: false; reasons: DecisionReason[] }

const shortlistIdOf = ({ searchId }: SearchState): string => `shortlist_${searchId}`

const hasEnded = (send: Send): boolean => workNote(send).endedAt !== null

/**
 * One operation ID opens at most one search, and a repeat gets its key. A new operation ID always
 * opens another, even for the same objective: a worker service that kept its receipts would
 * otherwise answer with its old drafts.
 */
export function createSearch(
  records: EvaluationRecords,
  { worker, scorer, digestArtifact }: SearchPorts,
  { projectKey, operationId, objective, baselineArtifact, ...rest }: OpenRequest,
  now: number
): OpenedSearch {
  const key = searchKey(projectKey, operationId)
  const { stateId: searchId } = key
  const refuse = (code: string, subject: string): OpenedSearch => ({
    ok: false,
    reasons: [decisionReason(code, subject)]
  })
  return records.transaction(() => {
    const stored = records.state(key)
    const opened = openSearch(
      { objective, baselineArtifact, digestArtifact },
      // a repeat may come after the deadline, and still has to get the same answer
      { searchId, ...rest, now: stored?.createdAt ?? now }
    )
    if (!opened.ok) {
      return opened
    }
    const { state } = opened
    const { policy, baselineScore } = state
    const plan: SearchPlan = { version: 1, objective, baselineArtifact, policy, baselineScore }
    const digest = searchPlanDigest(plan)
    if (stored !== null) {
      if (stored.documentDigest !== digest) {
        return refuse('operation_conflict', operationId)
      }
      // A repeat opening is still an opening: another nature may not take over the plan.
      if ([worker, scorer].some(({ nature }) => nature !== baselineScore.nature)) {
        return refuse('nature_mismatch', baselineScore.nature)
      }
      return { ok: true, key, digest }
    }
    // what a scripted service reports must never pass for a measured result
    if ([worker, scorer].some(({ nature }) => nature !== baselineScore.nature)) {
      return refuse('nature_mismatch', baselineScore.nature)
    }
    // Concurrent lanes run only for explicitly simulated services, whose scores can never
    // qualify a candidate; measured parallelism stays refused until governed isolation exists.
    if (policy.workers > 1 && worker.nature !== 'simulated') {
      return refuse('parallel_search_unavailable', String(policy.workers))
    }
    if (!keepsBounds(policy, { worker, scorer })) {
      return refuse('bounds_not_enforced', policy.bounds)
    }
    storeSearchPlan(records, projectKey, plan, now)
    records.openState(key, { documentDigest: digest, state, at: now })
    return { ok: true, key, digest }
  })
}

function openOrThrow(
  records: EvaluationRecords,
  digestArtifact: SearchPorts['digestArtifact'],
  key: StateKey
): { run: SearchRun; stored: StoredState } {
  const opened = openSearchRun(records, digestArtifact, key)
  if (opened === null) {
    throw new Error('search_unknown')
  }
  return opened
}

/** Work that the search no longer waits for is stopped at the next step. */
function stopUnwanted(
  { records, key }: SearchRun,
  state: SearchState,
  sends: readonly Send[],
  now: number
): void {
  for (const send of sends) {
    if (send.status === 'running' && !hasEnded(send) && !isWanted(openWork(state, sends, send))) {
      records.moveSend(key.projectKey, send.operationId, 'running', {
        status: 'stopping',
        dueAt: now
      })
    }
  }
}

/** Nothing new starts after this. `advanceSearch` then stops what is running. */
export function cancelSearch(
  records: EvaluationRecords,
  { digestArtifact }: Pick<SearchPorts, 'digestArtifact'>,
  key: StateKey,
  reason: CancelReason,
  now: number
): SearchOutcome {
  const { run } = openOrThrow(records, digestArtifact, key)
  return changeSearch(run, now, ({ state: before, sends }) => {
    const { state, outcome } = foldSearch(run.inputs, before, { type: 'cancel', reason, now })
    if (state !== before) {
      stopUnwanted(run, state, sends, now)
    }
    return { state, result: outcome }
  })
}

/** Ends a stopped search without a shortlist. Anywhere else it changes nothing. */
export function dropShortlist(
  records: EvaluationRecords,
  { digestArtifact }: Pick<SearchPorts, 'digestArtifact'>,
  key: StateKey,
  now: number
): void {
  const { run } = openOrThrow(records, digestArtifact, key)
  changeSearch(run, now, ({ state }) => ({
    state: foldOrThrow(run, state, { type: 'drop-shortlist', now }),
    result: null
  }))
}

function checkStop(
  run: SearchRun,
  before: SearchState,
  sends: readonly Send[],
  now: number
): SearchState {
  const awaited = sends.filter((send) => isOpenSend(send) && hasEnded(send)).map(budgetOperationId)
  const budget = assumeNoMoreCost(before.budget, awaited)
  // money held for a cost that is on its way may still pay for another draft
  if (searchStopReason(run.inputs.objective, { ...before, budget }, now) === null) {
    return before
  }
  const state = foldOrThrow(run, before, { type: 'check-stop', now })
  if (state !== before) {
    stopUnwanted(run, state, sends, now)
  }
  return state
}

type NextStep = { state: SearchState; request: SearchRequest | null }

const expiryOf = ({ inputs }: SearchRun, now: number): number =>
  Math.min(now + SEND_LIFETIME_MS, inputs.objective.limits.deadlineAt)

/** A draft that can't be checked with the money left is given up, or it would wait for ever. */
function takeCheck(run: SearchRun, before: SearchState, now: number): NextStep {
  const { inputs } = run
  const { objective } = inputs
  let state = before
  for (const { attemptId } of attemptsInOrder(before).filter((row) => row.state === 'drafted')) {
    const reserved = foldSearch(inputs, state, { type: 'reserve-score', attemptId, now })
    const sent = reserved.outcome.ok
      ? foldSearch(inputs, reserved.state, { type: 'dispatch-score', attemptId, now })
      : reserved
    const attempt = sent.state.attempts[attemptId]
    if (sent.outcome.ok && attempt.candidate) {
      return {
        state: sent.state,
        request: {
          kind: 'score',
          operationId: sendOperationId(scoreOperationId(attempt)),
          limits: state.policy.scoreBound,
          expiresAt: expiryOf(run, now),
          attemptId,
          candidate: attempt.candidate,
          baselineDigest: configurationDigest(objective.baseline.configuration),
          dataset: objective.dataset,
          developmentDigest: objective.developmentDigest,
          scoring: objective.scoring,
          environment: objective.environment
        }
      }
    }
    if (sent.outcome.reasons.some(({ code }) => code === 'budget_refused')) {
      state = foldOrThrow(run, state, {
        type: 'end-attempt',
        attemptId,
        ending: 'failed',
        usage: NO_USAGE,
        now
      })
    }
  }
  return { state, request: null }
}

function takeDraft(run: SearchRun, before: SearchState, now: number): NextStep {
  const { inputs } = run
  const { objective } = inputs
  let state = before
  let attemptId = attemptsInOrder(state).find((row) => row.state === 'reserved')?.attemptId
  if (attemptId === undefined) {
    const attempt = planDispatch(objective, state, now).at(0)
    const planned = attempt && foldSearch(inputs, state, { type: 'plan-attempt', attempt, now })
    if (!attempt || !planned?.outcome.ok) {
      return { state, request: null }
    }
    attemptId = attempt.attemptId
    state = planned.state
  }
  const attempt = state.attempts[attemptId]
  const operationId = sendOperationId(draftOperationId(attempt))
  const scratchId = `scratch_${draftOperationId(attempt)}`
  const sent = foldSearch(inputs, state, {
    type: 'dispatch-draft',
    attemptId,
    worker: { kind: 'agent', id: operationId },
    scratchId,
    now
  })
  const brief = workerBrief(objective, sent.state, attemptId)
  if (!sent.outcome.ok || brief === null) {
    // late charges can leave too little for an attempt that went back in line
    return {
      state: foldOrThrow(run, state, {
        type: 'end-attempt',
        attemptId,
        ending: 'not-sent',
        usage: NO_USAGE,
        now
      }),
      request: null
    }
  }
  return {
    state: sent.state,
    request: {
      kind: 'draft',
      operationId,
      limits: state.policy.draftBound,
      expiresAt: expiryOf(run, now),
      brief,
      model: attempt.model,
      scratchId
    }
  }
}

/** Reserves, dispatches and stores the next request together. Send it only after that. */
function takeNextRequest(
  run: SearchRun,
  ports: SearchPorts,
  away: readonly SearchRequest['kind'][],
  now: number
): PreparedRequest | null {
  const { records, key } = run
  return changeSearch<PreparedRequest | null>(run, now, ({ state: before, sends }) => {
    // an expired attempt leaves its lane while its worker may still run, so rows count
    const working = sends.filter((send) => isOpenSend(send) && !hasEnded(send))
    if (working.length >= before.policy.workers) {
      return { state: before, result: null }
    }
    if (canStartChecks(before) && !keepsBounds(before.policy, ports)) {
      throw new Error('bounds_not_enforced')
    }
    const isHeldBack = (kind: SearchRequest['kind']): boolean =>
      away.includes(kind) ||
      sends.some((send) => send.kind === kind && !isOpenSend(send) && !isDue(send, now))
    let step: NextStep = { state: before, request: null }
    if (canStartChecks(before) && !isHeldBack('score')) {
      step = takeCheck(run, before, now)
    }
    if (step.request === null && step.state.phase === 'searching' && !isHeldBack('draft')) {
      step = takeDraft(run, step.state, now)
    }
    const { state, request } = step
    if (request === null) {
      return { state, result: null }
    }
    const subjectId = request.kind === 'draft' ? request.brief.attemptId : request.attemptId
    records.addSend({
      key,
      operationId: request.operationId,
      kind: request.kind,
      subjectId,
      request,
      at: now,
      dueAt: now + CALL_WINDOW_MS
    })
    const attempt = state.attempts[subjectId]
    return { state, result: { request, artifact: artifactFor(run, { state, attempt, request }) } }
  })
}

/**
 * A person freezes the shortlist, once and before anyone validates it, so a search that has one
 * waits. Late results then only add their cost.
 */
function concludeSearch(run: SearchRun, now: number): 'waiting' | 'closed' {
  return changeSearch<'waiting' | 'closed'>(run, now, ({ state: before, sends }) => {
    let state = checkStop(run, before, sends, now)
    if (
      state.phase === 'stopped' &&
      shortlistCandidates(run.inputs.objective, state).length === 0
    ) {
      state = foldOrThrow(run, state, { type: 'freeze', shortlistId: shortlistIdOf(state), now })
    }
    const isOver = state.phase === 'frozen' || state.phase === 'empty'
    return isOver && !sends.some(isOpenSend)
      ? { state, result: 'closed', isOpen: false }
      : { state, result: 'waiting' }
  })
}

/** False when the candidates aren't the ones that the person saw. A repeat changes nothing. */
export function freezeSearch(
  records: EvaluationRecords,
  { digestArtifact }: Pick<SearchPorts, 'digestArtifact'>,
  key: StateKey,
  shownDigest: string,
  now: number
): boolean {
  const { run } = openOrThrow(records, digestArtifact, key)
  const { objective } = run.inputs
  return changeSearch(run, now, ({ state: before }) => {
    const isOver = before.phase === 'stopped' || before.phase === 'frozen'
    if (!isOver || shortlistDigest(objective, before) !== shownDigest) {
      return { state: before, result: false }
    }
    const shortlistId = shortlistIdOf(before)
    const state = foldOrThrow(run, before, { type: 'freeze', shortlistId, now })
    if (state.shortlist !== null) {
      const digest = shortlistFreezeDigest(state.shortlist)
      records.putDocument(key.projectKey, SHORTLIST_DOCUMENT, digest, state.shortlist, now)
    }
    return { state, result: true }
  })
}

async function startNext(
  run: SearchRun,
  ports: SearchPorts,
  clock: { now(): number; deadline: number }
): Promise<void> {
  const sends = run.records.sends(run.key)
  const away: SearchRequest['kind'][] = []
  for (const kind of ['draft', 'score'] as const) {
    if (await isAway(ports[kind === 'draft' ? 'worker' : 'scorer'], sends, kind, clock.now())) {
      away.push(kind)
    }
  }
  while (clock.now() < clock.deadline) {
    const prepared = takeNextRequest(run, ports, away, clock.now())
    if (prepared === null) {
      break
    }
    await sendRequest(run, ports, prepared, clock)
  }
}

/**
 * Settles what is due and starts what may start. `closed` once nothing is left to do. An error in
 * one part is thrown only after the others had their turn.
 */
export async function advanceSearch(
  records: EvaluationRecords,
  ports: SearchPorts,
  key: StateKey,
  clock: { now(): number; deadline: number }
): Promise<'waiting' | 'closed'> {
  const { run, stored } = openOrThrow(records, ports.digestArtifact, key)
  if (!stored.isOpen) {
    return 'closed'
  }
  // Nature is bound into the opened plan: no fold, lookup, stop or start through another
  // nature's service, whatever sends are already persisted. Held funds stay untouched.
  const plannedNature = searchStateSchema.parse(stored.state).baselineScore.nature
  if ([ports.worker, ports.scorer].some(({ nature }) => nature !== plannedNature)) {
    throw new Error('nature_mismatch')
  }
  const errors: unknown[] = []
  const startedAt = clock.now()
  changeSearch(run, startedAt, ({ state, sends }) => ({
    state: checkStop(run, state, sends, startedAt),
    result: null
  }))
  const due = records
    .sends(key)
    .filter((send) => isOpenSend(send) && isDue(send, clock.now()))
    .sort((left, right) => left.dueAt - right.dueAt)
  for (const { operationId } of due) {
    if (clock.now() < clock.deadline) {
      await settleRequest(run, ports, operationId, clock).catch((error) => errors.push(error))
    }
  }
  await startNext(run, ports, clock).catch((error) => errors.push(error))
  const progress = concludeSearch(run, clock.now())
  if (errors.length > 0) {
    throw errors[0]
  }
  return progress
}
