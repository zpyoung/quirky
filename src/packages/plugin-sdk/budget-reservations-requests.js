export const AMOUNTS = ['costMicros', 'activeMs']
export const COUNTS = ['iterations', 'resets']
export const LIMITS = [...AMOUNTS, ...COUNTS, 'concurrency']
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
const BOUND_KINDS = ['enforced', 'estimate', 'none']

export function isAmount(value) {
  return Number.isSafeInteger(value) && value >= 0
}

export function isText(value) {
  return typeof value === 'string' && value.length > 0
}

/** Reads an own key, so an ID such as `constructor` never finds an inherited value. */
export function entry(record, key) {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Copies known keys in a fixed order, so equal requests serialize equally. Null when invalid. */
function amounts(value, keys) {
  if (!isRecord(value) || Object.keys(value).some((key) => !keys.includes(key))) {
    return null
  }
  const present = keys.filter((key) => value[key] !== undefined)
  return present.every((key) => isAmount(value[key]))
    ? Object.fromEntries(present.map((key) => [key, value[key]]))
    : null
}

/** Why these limits can't govern work, or null when they can. */
export function limitsProblem({ limits, finalReserve, strict }) {
  if (strict.some((dimension) => limits[dimension] === undefined)) {
    return 'strict-without-limit'
  }
  const oversized = AMOUNTS.some(
    (dimension) =>
      limits[dimension] !== undefined &&
      finalReserve[dimension] > 0 &&
      finalReserve[dimension] >= limits[dimension]
  )
  return oversized ? 'reserve-exceeds-limit' : null
}

export function readAllowance(value) {
  const { id, parentId, state, strict = [], finalReserve = {}, deadlineAt = null } = value ?? {}
  if (
    !isText(id) ||
    !(parentId === null || isText(parentId)) ||
    state !== 'open' ||
    !Array.isArray(strict) ||
    strict.some((dimension) => !AMOUNTS.includes(dimension))
  ) {
    return { reason: 'invalid-allowance' }
  }
  const limits = amounts(value.limits, LIMITS)
  const reserve = amounts(finalReserve, AMOUNTS)
  if (limits === null || reserve === null || !(deadlineAt === null || isAmount(deadlineAt))) {
    return { reason: 'invalid-amount' }
  }
  const allowance = {
    id,
    parentId,
    state,
    limits,
    strict: AMOUNTS.filter((dimension) => strict.includes(dimension)),
    finalReserve: reserve,
    deadlineAt
  }
  const reason = limitsProblem(allowance)
  return reason ? { reason } : { allowance }
}

export function readOperation(value) {
  const { opId, digest, allowanceId, kind, pool, round, slots, metered, bound, boundKind } =
    value ?? {}
  const shaped =
    [opId, digest, allowanceId].every(isText) &&
    KINDS.includes(kind) &&
    (pool === 'final' ? isText(round) : pool === 'work' && round === null) &&
    typeof metered === 'boolean' &&
    isRecord(bound) &&
    isRecord(boundKind) &&
    AMOUNTS.every(
      (dimension) =>
        BOUND_KINDS.includes(boundKind[dimension]) &&
        (boundKind[dimension] === 'none') === (bound[dimension] === null)
    ) &&
    (metered || bound.costMicros === null)
  if (!shaped) {
    return { reason: 'invalid-operation' }
  }
  const uses = amounts(value.uses, COUNTS)
  if (
    uses === null ||
    !isAmount(slots) ||
    slots === 0 ||
    AMOUNTS.some((dimension) => bound[dimension] !== null && !isAmount(bound[dimension]))
  ) {
    return { reason: 'invalid-amount' }
  }
  return {
    request: {
      opId,
      digest,
      allowanceId,
      kind,
      pool,
      round,
      slots,
      uses,
      metered,
      bound: { costMicros: bound.costMicros, activeMs: bound.activeMs },
      boundKind: { costMicros: boundKind.costMicros, activeMs: boundKind.activeMs }
    }
  }
}
