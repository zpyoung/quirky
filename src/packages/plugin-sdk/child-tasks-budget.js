/** The part of the budget-reservations v1 rules that child attempts use, with its names. */
const COMPLETE = ['reported', 'estimated']
const KINDS = [
  'worker',
  'reviewer',
  'referee',
  'evaluator',
  'check',
  'tool',
  'retry',
  'correction',
  'reset',
  'nested-run'
]

export const QUALITIES = [...COMPLETE, 'partial', 'unavailable']

export function isAmount(value) {
  return Number.isSafeInteger(value) && value >= 0
}

export function isText(value) {
  return typeof value === 'string' && value.length > 0
}

function hasOnly(value, keys) {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.keys(value).every((key) => keys.includes(key) || value[key] === undefined)
  )
}

/** Null when it asks for something this version would silently ignore. */
export function readAllowance(value) {
  const { id, parentId, state, limits, strict = [], finalReserve = {}, deadlineAt = null } = value
  const { costMicros, concurrency } = limits ?? {}
  const valid =
    isText(id) &&
    (parentId === null || isText(parentId)) &&
    state === 'open' &&
    hasOnly(limits, ['costMicros', 'concurrency']) &&
    [costMicros, concurrency].every((limit) => limit === undefined || isAmount(limit)) &&
    Array.isArray(strict) &&
    strict.length === 0 &&
    hasOnly(finalReserve, []) &&
    (deadlineAt === null || isAmount(deadlineAt))
  return valid
    ? {
        id,
        parentId,
        state,
        limits: {
          ...(costMicros === undefined ? {} : { costMicros }),
          ...(concurrency === undefined ? {} : { concurrency })
        },
        strict,
        finalReserve: {},
        deadlineAt
      }
    : null
}

export function readReservation(value) {
  const { opId, digest, allowanceId, kind, pool, round, slots, uses, metered } = value
  const bound = value.bound ?? {}
  const boundKind = value.boundKind ?? {}
  const valid =
    [opId, digest, allowanceId].every(isText) &&
    KINDS.includes(kind) &&
    pool === 'work' &&
    round === null &&
    isAmount(slots) &&
    slots > 0 &&
    hasOnly(uses, []) &&
    typeof metered === 'boolean' &&
    ['enforced', 'estimate', 'none'].includes(boundKind.costMicros) &&
    (boundKind.costMicros === 'none') === (bound.costMicros === null) &&
    (bound.costMicros === null || (metered && isAmount(bound.costMicros))) &&
    bound.activeMs === null &&
    boundKind.activeMs === 'none'
  return valid
    ? {
        opId,
        digest,
        allowanceId,
        kind,
        pool,
        round,
        slots,
        uses: {},
        metered,
        bound: { costMicros: bound.costMicros, activeMs: null },
        boundKind: { costMicros: boundKind.costMicros, activeMs: 'none' }
      }
    : null
}

export function reserved(request, order) {
  return {
    request,
    order,
    state: 'reserved',
    hasSource: false,
    baselineMicros: 0,
    baselineKnown: true,
    highWaterMicros: null,
    quality: 'unavailable',
    final: false
  }
}

/** A total read against an unknown baseline shows only how far it rose, never what was spent. */
export function costOf({ baselineMicros, baselineKnown, highWaterMicros }) {
  if (highWaterMicros === null) {
    return null
  }
  const cost = highWaterMicros - baselineMicros
  return cost === 0 && !baselineKnown ? null : cost
}

/** A bound session can cost money whatever its request said. */
function isMetered(record) {
  return record.request.metered || record.hasSource || costOf(record) !== null
}

export function isMeasured(record) {
  return !isMetered(record) || (record.final && record.baselineKnown)
}

/** `held` is still promised, and Infinity when nothing bounds it. */
export function chargeOf(record) {
  if (record.state === 'released') {
    return { known: 0, held: 0 }
  }
  const known = costOf(record) ?? 0
  const open = record.state !== 'settled' && !(record.state === 'uncertain' && isMeasured(record))
  if (!open || !isMetered(record)) {
    return { known, held: 0 }
  }
  const { bound, boundKind } = record.request
  // An estimate of 0 bounds nothing: unknown use would count as 0.
  const unbounded =
    bound.costMicros === null || (boundKind.costMicros === 'estimate' && bound.costMicros === 0)
  return { known, held: unbounded ? Infinity : Math.max(0, bound.costMicros - known) }
}

function totals(records) {
  return records.reduce(
    (sum, record) => {
      const { known, held } = chargeOf(record)
      return { known: sum.known + known, held: sum.held + held }
    },
    { known: 0, held: 0 }
  )
}

function heldSlots(records) {
  return records.reduce(
    (sum, { state, request }) =>
      sum + (state === 'reserved' || state === 'dispatched' ? request.slots : 0),
    0
  )
}

/** Null when the work fits. A hold made after `order` yields to it. */
export function admissionProblem(allowance, records, request, now, order) {
  const refuse = (reason, extra) => ({ reason, allowanceId: allowance.id, ...extra })
  if (request.allowanceId !== allowance.id) {
    return { reason: 'allowance-unknown', allowanceId: request.allowanceId }
  }
  if (allowance.deadlineAt !== null && now >= allowance.deadlineAt) {
    return refuse('deadline-passed')
  }
  const others = records.filter(
    (record) =>
      record.request.opId !== request.opId && !(record.state === 'reserved' && record.order > order)
  )
  const { concurrency, costMicros } = allowance.limits
  if (concurrency !== undefined && heldSlots(others) + request.slots > concurrency) {
    return refuse('concurrency-limit')
  }
  if (costMicros === undefined || !request.metered) {
    return null
  }
  const { known, held } = totals(others)
  if (held === Infinity) {
    return refuse('usage-unmeasured', { dimension: 'costMicros' })
  }
  // A zero or missing bound still asks for something, so it can't pass an exhausted limit.
  const need = Math.max(1, request.bound.costMicros ?? 1)
  return need > costMicros - known - held
    ? refuse('limit-reached', { dimension: 'costMicros' })
    : null
}

export function withBaseline(record, baselineMicros) {
  return {
    ...record,
    hasSource: true,
    baselineMicros: Math.min(
      baselineMicros ?? record.highWaterMicros ?? 0,
      record.highWaterMicros ?? Infinity
    ),
    baselineKnown: baselineMicros !== null
  }
}

/** Keeps the highest total, so a repeated or late reading charges nothing. */
export function applyReading(record, { cumulativeMicros, quality, final }) {
  if (cumulativeMicros === null) {
    return record
  }
  const { baselineKnown, highWaterMicros: high } = record
  const baselineMicros = baselineKnown
    ? record.baselineMicros
    : Math.min(high === null ? cumulativeMicros : record.baselineMicros, cumulativeMicros)
  if (cumulativeMicros < Math.max(high ?? 0, baselineMicros)) {
    return { ...record, baselineMicros }
  }
  const rises = cumulativeMicros > (high ?? baselineMicros)
  if (!rises && record.state === 'released') {
    return record
  }
  const closes = final && COMPLETE.includes(quality)
  const next = {
    ...record,
    baselineMicros,
    highWaterMicros: cumulativeMicros,
    quality:
      !rises && record.final ? record.quality : quality === 'unavailable' ? 'partial' : quality,
    final: closes || (record.final && (!rises || record.state === 'settled'))
  }
  if (record.state === 'released') {
    return { ...next, state: 'uncertain' }
  }
  return next.state === 'uncertain' && isMeasured(next) ? { ...next, state: 'settled' } : next
}

export function summarizeRecords(allowance, records) {
  const { known, held } = totals(records)
  const { costMicros: limit, concurrency } = allowance.limits
  const sent = records.filter(({ state }) => state !== 'reserved' && state !== 'released')
  return {
    allowanceId: allowance.id,
    deadlineAt: allowance.deadlineAt,
    spentMicros: sent.some((record) => costOf(record) !== null) ? known : null,
    heldMicros: held === Infinity ? null : held,
    limitMicros: limit ?? null,
    remainingMicros:
      limit === undefined || held === Infinity ? null : Math.max(0, limit - known - held),
    remainingIsUpperBound: sent.some(
      (record) => isMetered(record) && !(isMeasured(record) && COMPLETE.includes(record.quality))
    ),
    concurrency: { used: heldSlots(records), limit: concurrency ?? null }
  }
}
