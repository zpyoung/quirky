import {
  applyReading,
  costOf,
  isAmount,
  isMeasured,
  isText,
  QUALITIES,
  withBaseline
} from './child-tasks-budget.js'
import { accept, refuse, sameJson, withAttempt } from './child-tasks-changes.js'

const BUSY = ['working', 'waiting']
const RUNNING = [...BUSY, 'idle']
const DELEGATED_LIMIT = 64

/** Evidence of a run beats an earlier report that nothing was sent. */
function reopened(attempt, at) {
  if (attempt.proof !== 'not-sent' && attempt.state !== 'reserved') {
    return { ...attempt, ran: true }
  }
  const { budget } = attempt
  const contradicted = attempt.proof === 'not-sent'
  return {
    ...attempt,
    ran: true,
    state: 'unverifiable',
    outcome: null,
    basis: null,
    proof: null,
    endedAt: null,
    observedAt: Math.max(attempt.observedAt ?? 0, at),
    budget: budget && { ...budget, state: contradicted ? 'uncertain' : 'dispatched' }
  }
}

function settledBudget(budget, proof) {
  if (!budget || !['reserved', 'dispatched'].includes(budget.state)) {
    return budget
  }
  if (proof === 'not-sent') {
    return { ...budget, state: 'released' }
  }
  return { ...budget, state: isMeasured(budget) ? 'settled' : 'uncertain' }
}

export function bind(tree, { sessionId, baselineMicros = 0, at }, child, attempt) {
  if (!isText(sessionId) || !(baselineMicros === null || isAmount(baselineMicros))) {
    return refuse(tree, 'invalid-event')
  }
  if (attempt.sessionId !== null) {
    return attempt.sessionId === sessionId
      ? accept(tree, { replayed: true })
      : refuse(tree, 'session-mismatch')
  }
  if (sessionId === tree.sessionId) {
    return refuse(tree, 'cycle')
  }
  const taken = Object.values(tree.children).some(({ attempts }) =>
    attempts.some((each) => each.sessionId === sessionId)
  )
  if (taken) {
    return refuse(tree, 'session-taken')
  }
  const bound = reopened(attempt, at)
  const budget = bound.budget && withBaseline(bound.budget, baselineMicros)
  return accept(withAttempt(tree, child, { ...bound, sessionId, budget }))
}

function readDelegated(value) {
  const valid =
    Array.isArray(value) &&
    value.length <= DELEGATED_LIMIT &&
    value.every(({ id, kind, state }) => [id, kind, state].every(isText))
  return valid ? value.map(({ id, kind, state }) => ({ id, kind, state })) : null
}

export function observe(tree, event, child, attempt) {
  const { state, at } = event
  const delegated =
    event.delegated === undefined ? attempt.delegated : readDelegated(event.delegated)
  if (![...RUNNING, 'unverifiable'].includes(state) || !delegated) {
    return refuse(tree, 'invalid-event')
  }
  const isLate = attempt.observedAt !== null && at < attempt.observedAt
  // Work that was never sent can't have been lost sight of.
  const isEmpty = state === 'unverifiable' && (attempt.state === 'reserved' || attempt.proof)
  if (attempt.proof === 'exited' || isLate || isEmpty) {
    return accept(tree, { replayed: true, attemptState: attempt.state })
  }
  const seen = RUNNING.includes(state) ? reopened(attempt, at) : attempt
  // A result was reported, but work seen since then says that the child isn't finished.
  const isDone = seen.state === 'done' || (seen.outcome !== null && state === 'idle')
  const next = {
    ...seen,
    observedAt: at,
    delegated,
    state: isDone && !BUSY.includes(state) ? 'done' : state
  }
  return accept(withAttempt(tree, child, next), { attemptState: next.state })
}

/** Higher wins, so reports in any order end the same and a contradicted success never stands. */
function endingRank({ outcome, basis }) {
  if (outcome === null) {
    return -1
  }
  if (outcome === 'cancelled') {
    return basis === 'stop-acknowledged' ? 1 : 3
  }
  return { unknown: 0, succeeded: 2, failed: 4 }[outcome]
}

export function end(tree, event, child, attempt) {
  const { outcome, basis = 'reported', proof = null, at } = event
  if (
    !['succeeded', 'failed', 'cancelled', 'unknown'].includes(outcome) ||
    !['reported', 'stop-acknowledged'].includes(basis) ||
    ![null, 'exited', 'not-sent'].includes(proof)
  ) {
    return refuse(tree, 'invalid-event')
  }
  if (proof === 'not-sent' && attempt.ran) {
    return refuse(tree, 'already-dispatched', { attemptState: attempt.state })
  }
  const showsRun = proof === 'exited' || (proof === null && outcome === 'succeeded')
  const seen = showsRun ? reopened(attempt, at) : attempt
  const ending = { outcome, basis }
  const better = endingRank(ending) > endingRank(seen) ? ending : null
  const proven = seen.proof ?? proof
  const isStillBusy = !proven && BUSY.includes(seen.state) && at <= (seen.observedAt ?? 0)
  const state = isStillBusy ? seen.state : 'done'
  const next = {
    ...seen,
    ...better,
    state,
    proof: proven,
    delegated: proven ? [] : seen.delegated,
    observedAt: Math.max(seen.observedAt ?? 0, at),
    endedAt: Math.min(seen.endedAt ?? at, at),
    budget: proven ? settledBudget(seen.budget, proven) : seen.budget
  }
  return sameJson(next, attempt)
    ? accept(tree, { replayed: true, attemptState: state })
    : accept(withAttempt(tree, child, next), { attemptState: state })
}

export function usage(tree, event, child, attempt) {
  const { cumulativeMicros, quality, final, at } = event
  if (
    !(cumulativeMicros === null || isAmount(cumulativeMicros)) ||
    !QUALITIES.includes(quality) ||
    typeof final !== 'boolean'
  ) {
    return refuse(tree, 'invalid-event')
  }
  if (!attempt.budget) {
    return refuse(tree, 'spend-denied')
  }
  const budget = applyReading(attempt.budget, { cumulativeMicros, quality, final })
  const chargedMicros = (costOf(budget) ?? 0) - (costOf(attempt.budget) ?? 0)
  const read = chargedMicros > 0 ? reopened({ ...attempt, budget }, at) : { ...attempt, budget }
  return accept(withAttempt(tree, child, read), { chargedMicros })
}

export function lostSight(attempt, at) {
  return attempt.proof || attempt.state === 'reserved'
    ? attempt
    : {
        ...attempt,
        state: attempt.state === 'done' ? 'done' : 'unverifiable',
        observedAt: Math.max(attempt.observedAt ?? 0, at),
        delegated: attempt.delegated.map((work) => ({ ...work, state: 'unverifiable' }))
      }
}

export function stopRequested(attempt, at) {
  if (attempt.proof || attempt.cancelRequestedAt !== null) {
    return attempt
  }
  const requested = { ...attempt, cancelRequestedAt: at }
  return attempt.state === 'reserved'
    ? {
        ...requested,
        state: 'done',
        outcome: 'cancelled',
        basis: 'reported',
        proof: 'not-sent',
        endedAt: at,
        budget: settledBudget(attempt.budget, 'not-sent')
      }
    : requested
}
