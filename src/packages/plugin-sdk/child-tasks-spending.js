import { foldBudget, summarizeBudget } from './budget-reservations.js'
import { isMeasured, wasSent } from './budget-reservations-accounting.js'
import { COUNTS, entry, readAllowance, readOperation } from './budget-reservations-requests.js'

/** Null when it is malformed or asks for something children can't use yet. */
export function readChildAllowance(value) {
  const { allowance } = readAllowance(value)
  const usable =
    allowance?.parentId === null &&
    [...COUNTS, 'activeMs'].every((dimension) => allowance.limits[dimension] === undefined) &&
    allowance.strict.length === 0 &&
    Object.keys(allowance.finalReserve).length === 0
  return usable ? allowance : null
}

/** Null when it is malformed or asks for something children can't use yet. */
export function readChildReservation(value) {
  const { request } = readOperation(value)
  const usable =
    request?.pool === 'work' &&
    Object.keys(request.uses).length === 0 &&
    request.boundKind.activeMs === 'none'
  return usable ? request : null
}

export function reservationOf(budget, opId) {
  return entry(budget.operations, opId)?.request ?? null
}

/** Cost is all that children measure, so it alone says whether an ended attempt is settled. */
export function budgetStateOf(budget, opId) {
  const record = entry(budget.operations, opId)
  return record?.state === 'uncertain' && isMeasured(record, 'costMicros')
    ? 'settled'
    : (record?.state ?? null)
}

/** Work seen running is held in full, even if it was never dispatched or was reported as unsent. */
function markSent(budget, opId) {
  const record = entry(budget.operations, opId)
  return !record || wasSent(record)
    ? budget
    : {
        ...budget,
        operations: { ...budget.operations, [opId]: { ...record, state: 'dispatched' } }
      }
}

/** Only proof ends a hold, so this never sends `recover`, which frees the slots of running work. */
export function holdFor(budget, { opId, ran, proof }) {
  const sent = ran ? markSent(budget, opId) : budget
  if (!proof) {
    return sent
  }
  return foldBudget(
    sent,
    proof === 'not-sent'
      ? { type: 'release', opId, proof }
      : { type: 'finish', opId, quality: 'unavailable', activeMs: null }
  ).state
}

function readSession(budget, opId, reading) {
  return foldBudget(budget, { type: 'observe', ...reading, opId, sourceKey: opId })
}

/** An attempt has one session, so its operation ID names the usage source too. */
export function bindSession(budget, opId, baselineMicros) {
  const sent = markSent(budget, opId)
  const bind = { type: 'bind', opId, sourceKey: opId, baselineMicros }
  const early = entry(sent.sources, opId)
  if (!early || baselineMicros === 0) {
    return foldBudget(sent, bind).state
  }
  // Usage was read before the baseline was known, so it is read again on top of that baseline.
  const { [opId]: _early, ...sources } = sent.sources
  const record = sent.operations[opId]
  const { quality, final } = record.readings[opId]
  const unread = {
    ...sent,
    sources,
    operations: { ...sent.operations, [opId]: { ...record, readings: {} } }
  }
  const cumulativeMicros = early.highWaterMicros
  return readSession(foldBudget(unread, bind).state, opId, { cumulativeMicros, quality, final })
    .state
}

/** The shared rules read a repeat as a cost of 0, but what came before the baseline is unknown. */
function repeatsUnknown(before, after, opId) {
  return (
    !after.operations[opId].readings[opId].based &&
    entry(before.sources, opId)?.highWaterMicros === after.sources[opId].highWaterMicros
  )
}

/** Without a `bind` the session counts as new, with a baseline of 0. */
export function readUsage(budget, opId, reading) {
  const sent = markSent(budget, opId)
  const bound = entry(sent.sources, opId) ? sent : bindSession(sent, opId, 0)
  const { state, outcome } = readSession(bound, opId, reading)
  const isEmpty =
    !outcome.ok ||
    reading.cumulativeMicros === null ||
    (outcome.chargedMicros === 0 && !wasSent(budget.operations[opId])) ||
    repeatsUnknown(budget, state, opId)
  return { budget: isEmpty ? budget : state, outcome }
}

export function describeBudget({ budget, allowanceId }) {
  const summary = summarizeBudget(budget, allowanceId)
  if (!summary) {
    return null
  }
  const { spentMicros, heldMicros, limitMicros, remainingMicros, remainingIsUpperBound } = summary
  return {
    allowanceId,
    deadlineAt: budget.allowances[allowanceId].deadlineAt,
    spentMicros,
    heldMicros,
    limitMicros,
    remainingMicros,
    remainingIsUpperBound,
    concurrency: summary.concurrency
  }
}
