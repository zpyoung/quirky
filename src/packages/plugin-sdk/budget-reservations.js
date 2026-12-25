import {
  chargeOf,
  isCompleteQuality,
  isMeasured,
  lineage,
  summarize,
  wasSent
} from './budget-reservations-accounting.js'
import { admit } from './budget-reservations-admission.js'
import { applyGrant, readGrant } from './budget-reservations-grants.js'
import {
  AMOUNTS,
  entry,
  isAmount,
  isText,
  readAllowance,
  readOperation
} from './budget-reservations-requests.js'

export const BUDGET_VERSION = 1

export { isCompleteQuality }

const QUALITIES = ['reported', 'estimated', 'partial', 'unavailable']

export function emptyBudget() {
  return { version: BUDGET_VERSION, allowances: {}, operations: {}, sources: {}, grants: [] }
}

function accept(state, extra) {
  return { state, outcome: { ok: true, ...extra } }
}

function refuse(state, reason, extra) {
  return { state, outcome: { ok: false, reason, ...extra } }
}

function withRecord(state, record) {
  return { ...state, operations: { ...state.operations, [record.request.opId]: record } }
}

function withSource(state, sourceKey, source) {
  return { ...state, sources: { ...state.sources, [sourceKey]: source } }
}

function withAllowance(state, allowance) {
  return { ...state, allowances: { ...state.allowances, [allowance.id]: allowance } }
}

function nextOrder(state) {
  return Object.values(state.operations).reduce((last, { order }) => Math.max(last, order), 0) + 1
}

/** Settles a finished operation once its cost and time are both known. */
function settle(record) {
  const awaited = record.state === 'uncertain' || record.assumed !== null
  return awaited && AMOUNTS.every((dimension) => isMeasured(record, dimension))
    ? { ...record, state: 'settled', reconciled: true }
    : record
}

function open(state, event) {
  const { allowance, reason } = readAllowance(event.allowance)
  if (reason) {
    return refuse(state, reason)
  }
  const opening = JSON.stringify(allowance)
  const existing = entry(state.allowances, allowance.id)
  if (existing) {
    return existing.opening === opening
      ? accept(state, { replayed: true })
      : refuse(state, 'allowance-mismatch', { allowanceId: allowance.id })
  }
  if (allowance.parentId !== null) {
    const levels = lineage(state, allowance.parentId)
    const closed = levels.find((level) => level.state === 'closed')
    if (levels.length === 0 || closed) {
      return refuse(state, closed ? 'allowance-closed' : 'allowance-unknown', {
        allowanceId: closed?.id ?? allowance.parentId
      })
    }
  }
  return accept(withAllowance(state, { ...allowance, opening }))
}

function close(state, { allowanceId }) {
  const allowance = entry(state.allowances, allowanceId)
  if (!allowance) {
    return refuse(state, 'allowance-unknown', { allowanceId })
  }
  return allowance.state === 'closed'
    ? accept(state, { replayed: true })
    : accept(withAllowance(state, { ...allowance, state: 'closed' }))
}

function reserve(state, event) {
  const { request, reason } = readOperation(event.operation)
  if (reason) {
    return refuse(state, reason)
  }
  if (!isAmount(event.now)) {
    return refuse(state, 'invalid-amount')
  }
  const existing = entry(state.operations, request.opId)
  if (existing) {
    return JSON.stringify(existing.request) === JSON.stringify(request)
      ? accept(state, { replayed: true, opState: existing.state })
      : refuse(state, 'operation-mismatch', { opState: existing.state })
  }
  const order = nextOrder(state)
  const { ok, overruns, ...refusal } = admit(state, request, event.now, order)
  if (!ok) {
    return refuse(state, refusal.reason, refusal)
  }
  const record = {
    request,
    order,
    state: 'reserved',
    readings: {},
    activeMs: null,
    assumed: null,
    reconciled: false,
    overruns,
    anomaly: null
  }
  return accept(withRecord(state, record), {
    opState: record.state,
    ...(overruns.length > 0 ? { overruns } : {})
  })
}

/** Runs admission again: the deadline, a cap or known spending may have moved since the hold. */
function dispatch(state, { opId, now }) {
  const record = entry(state.operations, opId)
  if (!record) {
    return refuse(state, 'operation-unknown')
  }
  if (record.state !== 'reserved') {
    return refuse(state, 'not-reserved', { opState: record.state })
  }
  if (!isAmount(now)) {
    return refuse(state, 'invalid-amount')
  }
  const { ok, overruns, ...refusal } = admit(state, record.request, now, record.order)
  if (!ok) {
    return refuse(state, refusal.reason, { ...refusal, opState: record.state })
  }
  // An overrun first seen here is newer than any work admitted since the hold.
  const sent = { ...record, state: 'dispatched', order: nextOrder(state), overruns }
  return accept(withRecord(state, sent), {
    opState: sent.state,
    ...(overruns.length > 0 ? { overruns } : {})
  })
}

function release(state, { opId, proof }) {
  const record = entry(state.operations, opId)
  if (!record) {
    return refuse(state, 'operation-unknown')
  }
  if (record.state === 'released') {
    return accept(state, { replayed: true, opState: record.state })
  }
  const unsent =
    record.state === 'reserved' ||
    (record.state === 'dispatched' &&
      proof === 'not-sent' &&
      chargeOf(record, 'costMicros').known === 0)
  return unsent
    ? accept(withRecord(state, { ...record, state: 'released' }), { opState: 'released' })
    : refuse(state, 'already-dispatched', { opState: record.state })
}

function recover(state) {
  const operations = Object.entries(state.operations).map(([opId, record]) => {
    const next = { reserved: 'released', dispatched: 'uncertain' }[record.state]
    return [opId, next ? settle({ ...record, state: next }) : record]
  })
  return accept({ ...state, operations: Object.fromEntries(operations) })
}

/** Charges only the rise above the source's highest total, to the operation the reading is about. */
function applyReading(state, sourceKey, reading) {
  const { opId, cumulativeMicros, quality, final, named } = reading
  const source = state.sources[sourceKey]
  if (cumulativeMicros === null) {
    return accept(state, { chargedMicros: 0 })
  }
  if (source.highWaterMicros === null) {
    return accept(withSource(state, sourceKey, { ...source, highWaterMicros: cumulativeMicros }), {
      chargedMicros: 0
    })
  }
  const record = state.operations[opId]
  const previous = record.readings[sourceKey]
  const rise = cumulativeMicros - source.highWaterMicros
  // A repeat proves a zero cost only from a known baseline, and unnamed it may be an earlier turn's.
  const provesNothing = rise === 0 && previous.costMicros === null && !(named && previous.based)
  if (rise < 0 || provesNothing || (rise === 0 && record.state === 'released')) {
    return accept(state, { chargedMicros: 0 })
  }
  const closes =
    final &&
    isCompleteQuality(quality) &&
    previous.based &&
    (named || record.state !== 'dispatched')
  const repeated = rise === 0 && previous.final && isCompleteQuality(previous.quality)
  const next = {
    ...record,
    readings: {
      ...record.readings,
      [sourceKey]: {
        ...previous,
        costMicros: (previous.costMicros ?? 0) + rise,
        quality: repeated ? previous.quality : quality === 'unavailable' ? 'partial' : quality,
        final: closes || (previous.final && (rise === 0 || record.state === 'settled'))
      }
    },
    ...(record.state === 'released' ? { state: 'uncertain', anomaly: 'charged-after-release' } : {})
  }
  return accept(
    withSource(withRecord(state, settle(next)), sourceKey, {
      ...source,
      highWaterMicros: cumulativeMicros
    }),
    { chargedMicros: rise }
  )
}

function bind(state, event) {
  const { opId, sourceKey, baselineMicros, baselineQuality = 'partial' } = event
  const record = entry(state.operations, opId)
  if (!record) {
    return refuse(state, 'operation-unknown')
  }
  if (!(baselineMicros === null || isAmount(baselineMicros))) {
    return refuse(state, 'invalid-amount')
  }
  if (!isText(sourceKey) || !QUALITIES.includes(baselineQuality)) {
    return refuse(state, 'invalid-event')
  }
  if (Object.hasOwn(record.readings, sourceKey)) {
    return accept(state, { replayed: true })
  }
  if (record.state === 'reserved') {
    return refuse(state, 'not-dispatched', { opState: record.state })
  }
  const source = entry(state.sources, sourceKey)
  // A late bind of earlier work can't show that the later work on this source is done.
  const isLate = source !== undefined && state.operations[source.opId].order > record.order
  const settledSource = source
    ? applyReading(state, sourceKey, {
        opId: source.opId,
        cumulativeMicros: baselineMicros,
        quality: baselineQuality,
        final: !isLate,
        named: !isLate
      })
    : accept(state, { chargedMicros: 0 })
  const highWaterMicros = source
    ? settledSource.state.sources[sourceKey].highWaterMicros
    : baselineMicros
  const reading = {
    costMicros: null,
    quality: 'unavailable',
    final: false,
    based: highWaterMicros !== null
  }
  const wasReleased = record.state === 'released'
  // Another session makes the cost unknown again, unless the user has accepted it.
  const reopens = wasReleased || (record.state === 'settled' && record.assumed === null)
  const bound = withRecord(settledSource.state, {
    ...record,
    state: reopens ? 'uncertain' : record.state,
    ...(wasReleased ? { anomaly: 'charged-after-release' } : {}),
    readings: { ...record.readings, [sourceKey]: reading }
  })
  return accept(
    withSource(bound, sourceKey, { opId: isLate ? source.opId : opId, highWaterMicros }),
    settledSource.outcome.chargedMicros > 0
      ? { chargedMicros: settledSource.outcome.chargedMicros }
      : {}
  )
}

function observe(state, event) {
  const { sourceKey, cumulativeMicros, quality, final, opId } = event
  if (!(cumulativeMicros === null || isAmount(cumulativeMicros))) {
    return refuse(state, 'invalid-amount')
  }
  if (!QUALITIES.includes(quality) || typeof final !== 'boolean') {
    return refuse(state, 'invalid-event')
  }
  const source = entry(state.sources, sourceKey)
  if (!source) {
    return refuse(state, 'source-unknown')
  }
  if (opId !== undefined) {
    const named = entry(state.operations, opId)
    if (!named || !Object.hasOwn(named.readings, sourceKey)) {
      return refuse(state, named ? 'source-mismatch' : 'operation-unknown')
    }
  }
  return applyReading(state, sourceKey, {
    opId: opId ?? source.opId,
    cumulativeMicros,
    quality,
    final,
    named: opId !== undefined
  })
}

function finish(state, { opId, quality, activeMs }) {
  const record = entry(state.operations, opId)
  if (!record) {
    return refuse(state, 'operation-unknown')
  }
  if (!QUALITIES.includes(quality)) {
    return refuse(state, 'invalid-event')
  }
  if (!(activeMs === null || isAmount(activeMs))) {
    return refuse(state, 'invalid-amount')
  }
  if (!wasSent(record)) {
    return refuse(state, 'not-dispatched', { opState: record.state })
  }
  const readings = Object.entries(record.readings).map(([sourceKey, reading]) => [
    sourceKey,
    {
      ...reading,
      final:
        reading.final ||
        (isCompleteQuality(quality) &&
          reading.based &&
          reading.costMicros !== null &&
          isCompleteQuality(reading.quality))
    }
  ])
  const ended = {
    ...record,
    readings: Object.fromEntries(readings),
    activeMs: activeMs === null ? record.activeMs : Math.max(record.activeMs ?? 0, activeMs)
  }
  const settled = AMOUNTS.every((dimension) => isMeasured(ended, dimension))
  const next =
    record.state === 'dispatched'
      ? { ...ended, state: settled ? 'settled' : 'uncertain' }
      : settle(ended)
  const replayed = JSON.stringify(next) === JSON.stringify(record)
  return accept(replayed ? state : withRecord(state, next), {
    opState: next.state,
    ...(replayed ? { replayed } : {})
  })
}

function grant(state, event) {
  if (!isAmount(event.now)) {
    return refuse(state, 'invalid-amount')
  }
  const { record, reason: unreadable } = readGrant(event)
  if (unreadable) {
    return refuse(state, unreadable)
  }
  const applied = state.grants.find(({ grantId }) => grantId === record.grantId)
  if (applied) {
    // The time is left out: a retry after a lost answer carries a later one.
    return JSON.stringify({ ...applied, at: 0 }) === JSON.stringify({ ...record, at: 0 })
      ? accept(state, { replayed: true })
      : refuse(state, 'grant-mismatch')
  }
  const { next, reason, dimension } = applyGrant(state, record)
  return next
    ? accept({ ...next, grants: [...next.grants, record] })
    : refuse(state, reason, dimension ? { dimension } : {})
}

const HANDLERS = {
  open,
  close,
  reserve,
  dispatch,
  bind,
  observe,
  finish,
  release,
  recover,
  grant
}

export function foldBudget(state, event) {
  if (state.version !== BUDGET_VERSION) {
    return refuse(state, 'unsupported-version')
  }
  const handler = entry(HANDLERS, event.type)
  return handler ? handler(state, event) : refuse(state, 'invalid-event')
}

export function summarizeBudget(state, allowanceId) {
  return state.version === BUDGET_VERSION ? summarize(state, allowanceId) : null
}
