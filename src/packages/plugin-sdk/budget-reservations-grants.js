import { isMeasured, isWithin, lineage } from './budget-reservations-accounting.js'
import {
  AMOUNTS,
  LIMITS,
  entry,
  isAmount,
  isText,
  limitsProblem
} from './budget-reservations-requests.js'

const isOptionalAmount = (value) => value === null || isAmount(value)

/** A section of an allowance that maps a dimension to an amount, where null is no limit. */
function amountSection(section, dimensions) {
  return {
    dimensions,
    accepts: isOptionalAmount,
    read: (allowance, dimension) => allowance[section][dimension] ?? null,
    write: (allowance, dimension, value) => {
      const { [dimension]: _previous, ...others } = allowance[section]
      return {
        ...allowance,
        [section]: value === null ? others : { ...others, [dimension]: value }
      }
    }
  }
}

const CHANGES = {
  limit: amountSection('limits', LIMITS),
  'final-reserve': amountSection('finalReserve', AMOUNTS),
  strict: {
    dimensions: AMOUNTS,
    accepts: (value) => typeof value === 'boolean',
    read: (allowance, dimension) => allowance.strict.includes(dimension),
    write: (allowance, dimension, value) => ({
      ...allowance,
      strict: AMOUNTS.filter((key) => (key === dimension ? value : allowance.strict.includes(key)))
    })
  },
  deadline: {
    dimensions: [null],
    accepts: isOptionalAmount,
    read: (allowance) => allowance.deadlineAt,
    write: (allowance, _dimension, value) => ({ ...allowance, deadlineAt: value })
  }
}

/** Copies the known fields in a fixed order, so a replayed grant serializes the same way. */
export function readGrant(event) {
  const { grantId, kind, allowanceId, via, now, dimension = null, from, to } = event
  if (![grantId, allowanceId, via].every(isText)) {
    return { reason: 'invalid-event' }
  }
  const shared = { grantId, kind, allowanceId, via, at: now }
  if (kind === 'accept-unmeasured') {
    const { opId, assumedMicros, assumedActiveMs = null } = event
    if (!isOptionalAmount(assumedMicros) || !isOptionalAmount(assumedActiveMs)) {
      return { reason: 'invalid-amount' }
    }
    return isText(opId)
      ? { record: { ...shared, opId, assumedMicros, assumedActiveMs } }
      : { reason: 'invalid-event' }
  }
  const change = entry(CHANGES, kind)
  if (!change?.dimensions.includes(dimension)) {
    return { reason: 'invalid-event' }
  }
  return change.accepts(from) && change.accepts(to)
    ? { record: { ...shared, dimension, from, to } }
    : { reason: 'invalid-amount' }
}

function acceptUnmeasured(state, { opId, allowanceId, assumedMicros, assumedActiveMs }) {
  const record = entry(state.operations, opId)
  if (!record) {
    return { reason: 'operation-unknown' }
  }
  const { request } = record
  if (!isWithin(state, request.allowanceId, allowanceId)) {
    return { reason: 'operation-mismatch' }
  }
  if (record.state !== 'uncertain') {
    return { reason: 'not-uncertain' }
  }
  const assumed = { costMicros: assumedMicros, activeMs: assumedActiveMs }
  const levels = lineage(state, request.allowanceId)
  const missing = AMOUNTS.find(
    (dimension) =>
      !isMeasured(record, dimension) &&
      levels.some(({ strict }) => strict.includes(dimension)) &&
      (assumed[dimension] === null || assumed[dimension] < (request.bound[dimension] ?? 0))
  )
  return missing
    ? { reason: 'assumption-required', dimension: missing }
    : {
        next: {
          ...state,
          operations: { ...state.operations, [opId]: { ...record, state: 'settled', assumed } }
        }
      }
}

export function applyGrant(state, grant) {
  const allowance = entry(state.allowances, grant.allowanceId)
  if (!allowance) {
    return { reason: 'allowance-unknown' }
  }
  if (grant.kind === 'accept-unmeasured') {
    return acceptUnmeasured(state, grant)
  }
  if (allowance.state === 'closed') {
    return { reason: 'allowance-closed' }
  }
  const change = CHANGES[grant.kind]
  // The writer decided from `from`, so a change made since then needs a new decision.
  if (change.read(allowance, grant.dimension) !== grant.from) {
    return { reason: 'grant-conflict' }
  }
  const changed = change.write(allowance, grant.dimension, grant.to)
  const reason = limitsProblem(changed)
  return reason
    ? { reason }
    : { next: { ...state, allowances: { ...state.allowances, [allowance.id]: changed } } }
}
