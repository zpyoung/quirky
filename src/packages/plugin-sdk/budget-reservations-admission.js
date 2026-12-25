import {
  boundOf,
  countUses,
  heldSlots,
  isWithin,
  lineage,
  recordsWithin,
  totalCharge,
  wasSent
} from './budget-reservations-accounting.js'
import { AMOUNTS, COUNTS, entry } from './budget-reservations-requests.js'

/** Later work is only admitted with the whole reserve free, so it settles every earlier overrun. */
function lastFundedWork(records, dimension) {
  return records.reduce(
    (last, { request, order }) =>
      request.pool === 'work' && (dimension === 'activeMs' || request.metered)
        ? Math.max(last, order)
        : last,
    0
  )
}

function fitsReserve(records, allowance, dimension, request, need) {
  const reserve = allowance.finalReserve[dimension] ?? 0
  const since = lastFundedWork(records, dimension)
  const drawn = records.filter(
    (record) =>
      record.request.pool === 'final' &&
      (record.request.round === request.round ||
        (record.order > since &&
          record.overruns.some(
            (overrun) => overrun.allowanceId === allowance.id && overrun.dimension === dimension
          )))
  )
  const { known, held } = totalCharge(drawn, dimension)
  return known + held + need <= reserve
}

/** Returns a refusal reason, 'overrun' for a final check past the cap, or null when it fits. */
function amountProblem(records, allowance, dimension, request) {
  const limit = allowance.limits[dimension]
  if (limit === undefined || (dimension === 'costMicros' && !request.metered)) {
    return null
  }
  const strict = allowance.strict.includes(dimension)
  const bound = boundOf(request, dimension)
  if (strict && request.boundKind[dimension] !== 'enforced') {
    return 'unbounded'
  }
  // A zero or missing bound still asks for something, so it can't pass an exhausted limit.
  const need = Math.max(1, bound ?? 1)
  const { known, held } = totalCharge(records, dimension)
  if (request.pool === 'final') {
    if (bound === null) {
      return 'unbounded'
    }
    if (known + held + need <= limit) {
      return null
    }
    if (!strict && fitsReserve(records, allowance, dimension, request, need)) {
      return 'overrun'
    }
    return held === Infinity ? 'usage-unmeasured' : 'limit-reached'
  }
  if (held === Infinity) {
    return 'usage-unmeasured'
  }
  const left = limit - known - held
  if (need > left) {
    return 'limit-reached'
  }
  return need > left - (allowance.finalReserve[dimension] ?? 0) ? 'final-check-reserve' : null
}

function verifiesSentWork(state, { allowanceId, round }) {
  const work = entry(state.operations, round)
  return (
    work?.request.pool === 'work' &&
    wasSent(work) &&
    isWithin(state, work.request.allowanceId, allowanceId)
  )
}

function levelProblem(records, allowance, request, now) {
  const { limits, deadlineAt } = allowance
  if (allowance.state !== 'open') {
    return 'allowance-closed'
  }
  if (deadlineAt !== null && now >= deadlineAt) {
    return 'deadline-passed'
  }
  if (limits.concurrency !== undefined && heldSlots(records) + request.slots > limits.concurrency) {
    return 'concurrency-limit'
  }
  const count = COUNTS.find(
    (key) =>
      limits[key] !== undefined &&
      (request.uses[key] ?? 0) > 0 &&
      countUses(records, key) + request.uses[key] > limits[key]
  )
  return count ? `${count}-limit` : null
}

/** `order` is the operation's place in line: a hold made after it yields to it at dispatch. */
export function admit(state, request, now, order) {
  const levels = lineage(state, request.allowanceId)
  if (levels.length === 0) {
    return { ok: false, reason: 'allowance-unknown' }
  }
  if (request.pool === 'final' && !verifiesSentWork(state, request)) {
    return { ok: false, reason: 'round-invalid' }
  }
  const overruns = []
  for (const allowance of levels) {
    const refuse = (reason, extra) => ({ ok: false, reason, allowanceId: allowance.id, ...extra })
    const records = recordsWithin(state, allowance.id).filter(
      (record) =>
        record.request.opId !== request.opId &&
        !(record.state === 'reserved' && record.order > order)
    )
    const problem = levelProblem(records, allowance, request, now)
    if (problem) {
      return refuse(problem)
    }
    for (const dimension of AMOUNTS) {
      const amount = amountProblem(records, allowance, dimension, request)
      if (amount === 'overrun') {
        overruns.push({ allowanceId: allowance.id, dimension })
      } else if (amount) {
        return refuse(amount, { dimension })
      }
    }
  }
  return { ok: true, overruns }
}
