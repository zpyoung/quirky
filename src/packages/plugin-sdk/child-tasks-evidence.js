import { isAmount, isText } from './budget-reservations-requests.js'
import { accept, refuse, sameJson, withAttempt } from './child-tasks-changes.js'
import { bindSession, readUsage } from './child-tasks-spending.js'

const BUSY = ['working', 'waiting']
const RUNNING = [...BUSY, 'idle']
const DELEGATED_LIMIT = 64

/** Evidence of a run beats an earlier report that nothing was sent. */
function reopened(attempt, at) {
  if (attempt.proof !== 'not-sent' && attempt.state !== 'reserved') {
    return { ...attempt, ran: true }
  }
  return {
    ...attempt,
    ran: true,
    state: 'unverifiable',
    outcome: null,
    basis: null,
    proof: null,
    endedAt: null,
    observedAt: Math.max(attempt.observedAt ?? 0, at)
  }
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
  const bound = { ...reopened(attempt, at), sessionId }
  const budget = bindSession(tree.budget, attempt.opId, baselineMicros)
  return accept(withAttempt(tree, child, bound, budget))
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
    endedAt: Math.min(seen.endedAt ?? at, at)
  }
  return sameJson(next, attempt)
    ? accept(tree, { replayed: true, attemptState: state })
    : accept(withAttempt(tree, child, next), { attemptState: state })
}

export function usage(tree, { cumulativeMicros, quality, final, at }, child, attempt) {
  const reading = { cumulativeMicros, quality, final }
  const { budget, outcome } = readUsage(tree.budget, attempt.opId, reading)
  if (!outcome.ok) {
    return refuse(tree, outcome.reason === 'source-unknown' ? 'spend-denied' : 'invalid-event')
  }
  const { chargedMicros } = outcome
  const read = chargedMicros > 0 ? reopened(attempt, at) : attempt
  return accept(withAttempt(tree, child, read, budget), { chargedMicros })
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
        endedAt: at
      }
    : requested
}
