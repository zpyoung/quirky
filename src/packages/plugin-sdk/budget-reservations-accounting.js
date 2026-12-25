import { COUNTS, entry } from './budget-reservations-requests.js'

const COMPLETE = ['reported', 'estimated']

export function isCompleteQuality(quality) {
  return COMPLETE.includes(quality)
}

/** An allowance and its ancestors, nearest first. Empty when the allowance is unknown. */
export function lineage(state, allowanceId) {
  const levels = []
  let allowance = entry(state.allowances, allowanceId)
  while (allowance) {
    levels.push(allowance)
    allowance = allowance.parentId === null ? null : entry(state.allowances, allowance.parentId)
  }
  return levels
}

export function isWithin(state, allowanceId, ancestorId) {
  return lineage(state, allowanceId).some(({ id }) => id === ancestorId)
}

function measured(record, dimension) {
  if (dimension === 'activeMs') {
    return record.activeMs
  }
  const costs = Object.values(record.readings).flatMap(({ costMicros }) =>
    costMicros === null ? [] : [costMicros]
  )
  return costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0)
}

export function wasSent({ state }) {
  return state !== 'reserved' && state !== 'released'
}

/** Work declared free still costs money once a usage source is found for it. */
function isMetered(record) {
  return record.request.metered || Object.keys(record.readings).length > 0
}

export function isMeasured(record, dimension) {
  if (dimension === 'activeMs') {
    return record.activeMs !== null
  }
  const readings = Object.values(record.readings)
  return !isMetered(record) || (readings.length > 0 && readings.every(({ final }) => final))
}

/** Null when nothing limits the use. An estimate of 0 is no bound: unknown use would count as 0. */
export function boundOf({ bound, boundKind }, dimension) {
  return boundKind[dimension] === 'estimate' && bound[dimension] === 0 ? null : bound[dimension]
}

function qualityOf(record) {
  const readings = Object.values(record.readings)
  if (measured(record, 'costMicros') === null) {
    return 'unavailable'
  }
  if (readings.some(({ final, quality }) => !final || !isCompleteQuality(quality))) {
    return 'partial'
  }
  return readings.some(({ quality }) => quality === 'estimated') ? 'estimated' : 'reported'
}

/** `known` was observed or entered by the user. `held` is still promised; Infinity has no bound. */
export function chargeOf(record, dimension) {
  if (record.state === 'released') {
    return { known: 0, held: 0 }
  }
  const complete = isMeasured(record, dimension)
  const entered = complete ? 0 : (record.assumed?.[dimension] ?? 0)
  const known = Math.max(measured(record, dimension) ?? 0, entered)
  const open =
    record.state === 'reserved' ||
    record.state === 'dispatched' ||
    (record.state === 'uncertain' && !complete)
  if (!open || (dimension === 'costMicros' && !isMetered(record))) {
    return { known, held: 0 }
  }
  const bound = boundOf(record.request, dimension)
  return { known, held: bound === null ? Infinity : Math.max(0, bound - known) }
}

export function recordsWithin(state, allowanceId) {
  return Object.values(state.operations).filter((record) =>
    isWithin(state, record.request.allowanceId, allowanceId)
  )
}

export function totalCharge(records, dimension) {
  let known = 0
  let held = 0
  for (const record of records) {
    const charge = chargeOf(record, dimension)
    known += charge.known
    held += charge.held
  }
  return { known, held }
}

export function countUses(records, count) {
  return records.reduce(
    (sum, { state, request }) => sum + (state === 'released' ? 0 : (request.uses[count] ?? 0)),
    0
  )
}

export function heldSlots(records) {
  return records.reduce(
    (sum, { state, request }) =>
      sum + (state === 'reserved' || state === 'dispatched' ? request.slots : 0),
    0
  )
}

function summarizeAmount(records, dimension, limit) {
  const { known, held } = totalCharge(records, dimension)
  const sent = records.filter(wasSent)
  const hasAmount = sent.some(
    (record) =>
      measured(record, dimension) !== null || typeof record.assumed?.[dimension] === 'number'
  )
  return {
    spent: hasAmount ? known : null,
    held: held === Infinity ? null : held,
    limit: limit ?? null,
    remaining: limit === undefined || held === Infinity ? null : Math.max(0, limit - known - held),
    remainingIsUpperBound: sent.some((record) =>
      dimension === 'costMicros'
        ? isMetered(record) && !isCompleteQuality(qualityOf(record))
        : !isMeasured(record, dimension)
    )
  }
}

export function summarize(state, allowanceId) {
  const allowance = entry(state.allowances, allowanceId)
  if (!allowance) {
    return null
  }
  const records = recordsWithin(state, allowanceId)
  const cost = summarizeAmount(records, 'costMicros', allowance.limits.costMicros)
  const counts = { reported: 0, estimated: 0, partial: 0, unavailable: 0 }
  let assumedMicros = 0
  let reconciledMicros = 0
  for (const record of records) {
    if (wasSent(record) && isMetered(record)) {
      counts[qualityOf(record)] += 1
    }
    const charged = chargeOf(record, 'costMicros').known
    assumedMicros += charged - Math.min(charged, measured(record, 'costMicros') ?? 0)
    reconciledMicros += record.reconciled ? charged : 0
  }
  const usage = (count) => ({
    used: countUses(records, count),
    limit: allowance.limits[count] ?? null
  })
  return {
    spentMicros: cost.spent,
    heldMicros: cost.held,
    limitMicros: cost.limit,
    remainingMicros: cost.remaining,
    remainingIsUpperBound: cost.remainingIsUpperBound,
    assumedMicros,
    reconciledMicros,
    quality: overallQuality(counts),
    counts,
    activeMs: summarizeAmount(records, 'activeMs', allowance.limits.activeMs),
    ...Object.fromEntries(COUNTS.map((count) => [count, usage(count)])),
    concurrency: { used: heldSlots(records), limit: allowance.limits.concurrency ?? null }
  }
}

function overallQuality(counts) {
  const measuredCount = counts.reported + counts.estimated + counts.partial
  if (measuredCount === 0) {
    return counts.unavailable === 0 ? 'none' : 'unavailable'
  }
  if (counts.partial > 0 || counts.unavailable > 0) {
    return 'partial'
  }
  return counts.estimated > 0 ? 'estimated' : 'reported'
}
