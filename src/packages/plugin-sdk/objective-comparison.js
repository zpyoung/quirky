export const OBJECTIVE_COMPARISON_VERSION = 1
export const COMPARISON_CANDIDATE_LIMIT = 200
export const COMPARISON_METRIC_LIMIT = 16

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/
const DIGEST = /^[0-9a-f]{64}$/
const CONSTRAINT_STATUSES = ['passed', 'failed', 'unknown']
const COMPARISON_KEYS = [
  'version',
  'id',
  'revision',
  'basis',
  'constraints',
  'metrics',
  'uncertainty'
]
const CANDIDATE_KEYS = ['version', 'id', 'parentId', 'withdrawn', 'basis', 'constraints', 'metrics']
const METRIC_KEYS = ['id', 'unit', 'direction', 'tolerance', 'limit']
const MEASUREMENT_KEYS = ['value', 'unit', 'uncertainty', 'samples', 'reason', 'evidence']
const POLICY_KEYS = ['mode', 'order', 'chosenId', 'incumbentId']

const isToken = (value) => typeof value === 'string' && TOKEN.test(value)
const isTokenOrNull = (value) => value === null || isToken(value)
const isFiniteOrNull = (value) => value === null || Number.isFinite(value)
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const hasExactKeys = (value, keys) =>
  isRecord(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key))
const isUnique = (values) => new Set(values).size === values.length
const ownValue = (record, key) => (Object.hasOwn(record, key) ? record[key] : undefined)

function isBasis(basis, isValue) {
  return (
    isRecord(basis) && Object.entries(basis).every(([key, value]) => isToken(key) && isValue(value))
  )
}

function isMetric(metric) {
  return (
    hasExactKeys(metric, METRIC_KEYS) &&
    isToken(metric.id) &&
    isToken(metric.unit) &&
    (metric.direction === 'maximize' || metric.direction === 'minimize') &&
    Number.isFinite(metric.tolerance) &&
    metric.tolerance >= 0 &&
    isFiniteOrNull(metric.limit)
  )
}

function isUncertainty(uncertainty, value) {
  return (
    uncertainty === null ||
    (value !== null &&
      hasExactKeys(uncertainty, ['low', 'high']) &&
      isFiniteOrNull(uncertainty.low) &&
      isFiniteOrNull(uncertainty.high) &&
      (uncertainty.low ?? -Infinity) <= value &&
      value <= (uncertainty.high ?? Infinity))
  )
}

function isMeasurement(measurement) {
  return (
    hasExactKeys(measurement, MEASUREMENT_KEYS) &&
    isFiniteOrNull(measurement.value) &&
    isToken(measurement.unit) &&
    isUncertainty(measurement.uncertainty, measurement.value) &&
    (measurement.samples === null ||
      (Number.isSafeInteger(measurement.samples) && measurement.samples >= 0)) &&
    isTokenOrNull(measurement.reason) &&
    Array.isArray(measurement.evidence) &&
    measurement.evidence.length <= 16 &&
    measurement.evidence.every(
      (entry) =>
        hasExactKeys(entry, ['id', 'digest']) &&
        isToken(entry.id) &&
        (entry.digest === null || (typeof entry.digest === 'string' && DIGEST.test(entry.digest)))
    )
  )
}

function comparisonProblem(value) {
  if (typeof value?.version === 'number' && value.version !== OBJECTIVE_COMPARISON_VERSION) {
    return 'unsupported_version'
  }
  const valid =
    hasExactKeys(value, COMPARISON_KEYS) &&
    value.version === OBJECTIVE_COMPARISON_VERSION &&
    isToken(value.id) &&
    isToken(value.revision) &&
    isBasis(value.basis, isToken) &&
    Array.isArray(value.constraints) &&
    value.constraints.every(isToken) &&
    isUnique(value.constraints) &&
    Array.isArray(value.metrics) &&
    value.metrics.length >= 1 &&
    value.metrics.length <= COMPARISON_METRIC_LIMIT &&
    value.metrics.every(isMetric) &&
    isUnique(value.metrics.map(({ id }) => id)) &&
    value.uncertainty === 'supported-only'
  return valid ? null : 'malformed_comparison'
}

function candidateProblem(value) {
  if (typeof value?.version === 'number' && value.version !== OBJECTIVE_COMPARISON_VERSION) {
    return 'unsupported_version'
  }
  const valid =
    hasExactKeys(value, CANDIDATE_KEYS) &&
    value.version === OBJECTIVE_COMPARISON_VERSION &&
    isToken(value.id) &&
    isTokenOrNull(value.parentId) &&
    isTokenOrNull(value.withdrawn) &&
    isBasis(value.basis, isTokenOrNull) &&
    Array.isArray(value.constraints) &&
    value.constraints.every(
      (entry) =>
        hasExactKeys(entry, ['id', 'status', 'reason']) &&
        isToken(entry.id) &&
        CONSTRAINT_STATUSES.includes(entry.status) &&
        isTokenOrNull(entry.reason)
    ) &&
    isUnique(value.constraints.map(({ id }) => id)) &&
    isRecord(value.metrics) &&
    Object.entries(value.metrics).every(([id, entry]) => isToken(id) && isMeasurement(entry))
  return valid ? null : 'malformed_candidate'
}

/** Worst and best supported values with larger always better, or null when not measured. */
function orientedRange(metric, measurement) {
  if (!measurement || measurement.value === null || measurement.unit !== metric.unit) {
    return null
  }
  const low = measurement.uncertainty
    ? (measurement.uncertainty.low ?? -Infinity)
    : measurement.value
  const high = measurement.uncertainty
    ? (measurement.uncertainty.high ?? Infinity)
    : measurement.value
  return metric.direction === 'maximize' ? { worst: low, best: high } : { worst: -high, best: -low }
}

// absorbs binary rounding in the values compared; a range's other end would loosen the check
function slack(...values) {
  return 1e-12 * Math.max(...values.map((value) => (Number.isFinite(value) ? Math.abs(value) : 0)))
}

/** How `a` compares with `b` on one metric, using only differences the uncertainty supports. */
export function compareMeasurements(metric, a, b) {
  const left = orientedRange(metric, a)
  const right = orientedRange(metric, b)
  if (!left || !right) {
    return { relation: 'unknown', noWorse: false }
  }
  // two unbounded ends give Infinity - Infinity; nothing is supported there
  const least =
    Number.isFinite(left.worst) && Number.isFinite(right.best) ? left.worst - right.best : -Infinity
  const most =
    Number.isFinite(left.best) && Number.isFinite(right.worst) ? left.best - right.worst : Infinity
  const marginOf = (...ends) => metric.tolerance + slack(metric.tolerance, ...ends)
  const leastMargin = marginOf(left.worst, right.best)
  const mostMargin = marginOf(left.best, right.worst)
  const noWorse = least >= -leastMargin
  const relation =
    least > leastMargin
      ? 'better'
      : most < -mostMargin
        ? 'worse'
        : noWorse && most <= mostMargin
          ? 'equal'
          : 'uncertain'
  return { relation, noWorse }
}

function limitStatus(metric, measurement) {
  const range = orientedRange(metric, measurement)
  if (!range) {
    return 'unknown'
  }
  const limit = metric.direction === 'maximize' ? metric.limit : -metric.limit
  const isMetBy = (end) => end >= limit - slack(limit, end)
  return isMetBy(range.worst) ? 'passed' : isMetBy(range.best) ? 'unknown' : 'failed'
}

function basisReasons(comparison, candidate) {
  const keys = new Set([...Object.keys(comparison.basis), ...Object.keys(candidate.basis)])
  return [...keys].sort().flatMap((key) => {
    const actual = ownValue(candidate.basis, key) ?? null
    return actual === null
      ? [`basis_unknown:${key}`]
      : actual === ownValue(comparison.basis, key)
        ? []
        : [`basis_mismatch:${key}`]
  })
}

function constraintReasons(comparison, candidate) {
  const failed = []
  const unknown = []
  const recorded = new Map(candidate.constraints.map((entry) => [entry.id, entry]))
  for (const id of new Set([...comparison.constraints, ...recorded.keys()])) {
    const status = recorded.get(id)?.status ?? 'unknown'
    if (status !== 'passed') {
      ;(status === 'failed' ? failed : unknown).push(`constraint_${status}:${id}`)
    }
  }
  for (const metric of comparison.metrics) {
    if (metric.limit === null) {
      continue
    }
    const status = limitStatus(metric, ownValue(candidate.metrics, metric.id))
    if (status !== 'passed') {
      ;(status === 'failed' ? failed : unknown).push(`limit_${status}:${metric.id}`)
    }
  }
  return { failed, unknown }
}

function missingMetricReasons(comparison, candidate) {
  return comparison.metrics.flatMap(({ id, unit }) => {
    const measurement = ownValue(candidate.metrics, id)
    if (!measurement || measurement.value === null) {
      return [`metric_unknown:${id}`]
    }
    return measurement.unit === unit ? [] : [`metric_unit_mismatch:${id}`]
  })
}

function standingBeforeDominance(comparison, candidate) {
  if (candidate.withdrawn !== null) {
    return {
      standing: 'withdrawn',
      selectable: false,
      reasons: [`withdrawn:${candidate.withdrawn}`]
    }
  }
  const basis = basisReasons(comparison, candidate)
  if (basis.length > 0) {
    return { standing: 'not-comparable', selectable: false, reasons: basis }
  }
  const { failed, unknown } = constraintReasons(comparison, candidate)
  if (failed.length > 0) {
    return { standing: 'infeasible', selectable: false, reasons: [...failed, ...unknown] }
  }
  const missing = missingMetricReasons(comparison, candidate)
  if (unknown.length > 0 || missing.length > 0) {
    return {
      standing: 'inconclusive',
      selectable: unknown.length === 0,
      reasons: [...unknown, ...missing]
    }
  }
  return { standing: 'frontier', selectable: true, reasons: [] }
}

function pairRelation(metrics, a, b) {
  const better = []
  let dominates = true
  let equal = true
  let uncertain = false
  for (const metric of metrics) {
    const { relation, noWorse } = compareMeasurements(
      metric,
      ownValue(a.metrics, metric.id),
      ownValue(b.metrics, metric.id)
    )
    if (relation === 'better') {
      better.push(metric.id)
    }
    dominates &&= noWorse
    equal &&= relation === 'equal'
    uncertain ||= relation === 'uncertain'
  }
  return { dominates: dominates && better.length > 0, better, equal, uncertain }
}

function ancestorsOf(id, dominators) {
  const seen = new Set()
  const pending = [...dominators.get(id)]
  while (pending.length > 0) {
    const next = pending.pop()
    if (!seen.has(next)) {
      seen.add(next)
      pending.push(...dominators.get(next))
    }
  }
  return seen
}

/**
 * Sorts candidates into a Pareto frontier and explained exclusions. Mandatory constraints come
 * first; a candidate is excluded only by a difference its uncertainty supports. Total: unreadable
 * input is reported, never thrown, and never lands on the frontier.
 */
export function compareCandidates(comparison, candidates) {
  const problem =
    comparisonProblem(comparison) ??
    (!Array.isArray(candidates) || candidates.length > COMPARISON_CANDIDATE_LIMIT
      ? 'malformed_candidates'
      : null)
  if (problem) {
    return { status: 'unreadable', reason: problem, rows: [] }
  }
  const idCounts = new Map()
  for (const candidate of candidates) {
    idCounts.set(candidate?.id, (idCounts.get(candidate?.id) ?? 0) + 1)
  }
  const rows = candidates.map((candidate) => {
    const invalid =
      candidateProblem(candidate) ?? (idCounts.get(candidate.id) > 1 ? 'duplicate_id' : null)
    return {
      id: isToken(candidate?.id) ? candidate.id : null,
      ...(invalid
        ? { standing: 'unreadable', selectable: false, reasons: [invalid] }
        : standingBeforeDominance(comparison, candidate)),
      dominatedBy: [],
      tiedWith: [],
      uncertainAgainst: []
    }
  })
  const contenders = rows.flatMap((row, index) =>
    row.standing === 'frontier' ? [{ row, candidate: candidates[index] }] : []
  )
  const dominators = new Map(contenders.map(({ row }) => [row.id, []]))
  for (const { row, candidate } of contenders) {
    for (const other of contenders) {
      if (other.row === row) {
        continue
      }
      const relation = pairRelation(comparison.metrics, other.candidate, candidate)
      if (relation.dominates) {
        row.dominatedBy.push({ id: other.row.id, better: relation.better })
        dominators.get(row.id).push(other.row.id)
      } else if (relation.equal) {
        row.tiedWith.push(other.row.id)
      } else if (relation.uncertain) {
        row.uncertainAgainst.push(other.row.id)
      }
    }
  }
  for (const { row } of contenders) {
    row.uncertainAgainst = row.uncertainAgainst.filter((id) => !dominators.get(id).includes(row.id))
  }
  const ancestors = new Map(contenders.map(({ row }) => [row.id, ancestorsOf(row.id, dominators)]))
  for (const { row } of contenders) {
    if (row.dominatedBy.length === 0) {
      continue
    }
    // tolerances aren't transitive, so three or more metrics can dominate in a circle; keep that circle
    const isCircle = [...ancestors.get(row.id)].every((id) => ancestors.get(id).has(row.id))
    if (isCircle) {
      row.reasons.push('tolerance_cycle')
    } else {
      row.standing = 'dominated'
      row.reasons.push(...row.dominatedBy.map(({ id }) => `dominated_by:${id}`))
    }
  }
  return { status: 'compared', reason: null, rows }
}

function isPolicy(policy) {
  return (
    hasExactKeys(policy, POLICY_KEYS) &&
    (policy.mode === 'ask' || policy.mode === 'order') &&
    Array.isArray(policy.order) &&
    policy.order.every(isToken) &&
    isTokenOrNull(policy.chosenId) &&
    isTokenOrNull(policy.incumbentId)
  )
}

function everyPairEqual(candidates, isEqual) {
  return candidates.every((left, index) =>
    candidates.slice(index + 1).every((right) => isEqual(left, right))
  )
}

/** Drops the candidates each metric beats, and stops at the first one that doesn't end in a tie. */
function narrowByOrder(metrics, order, contenders) {
  let remaining = contenders
  for (const id of order) {
    const metric = metrics.find((entry) => entry.id === id)
    if (!metric) {
      return { remaining, resolved: false }
    }
    const relation = (left, right) =>
      compareMeasurements(metric, ownValue(left.metrics, id), ownValue(right.metrics, id)).relation
    const current = remaining
    remaining = current.filter(
      (candidate) => !current.some((other) => relation(other, candidate) === 'better')
    )
    // an overlap or a missing value is no tie, so a later metric must not decide it
    if (!everyPairEqual(remaining, (left, right) => relation(left, right) === 'equal')) {
      return { remaining, resolved: false }
    }
  }
  return { remaining, resolved: true }
}

/**
 * Picks a result only when that is authorized: the user's own valid choice, a sole or equivalent
 * survivor, or the configured order. Everything else is a question for the user, including any
 * choice that would rest on a value nobody measured.
 */
export function selectCandidate(comparison, candidates, policy) {
  const report = compareCandidates(comparison, candidates)
  if (report.status === 'unreadable') {
    return { kind: 'none', reason: report.reason }
  }
  if (!isPolicy(policy)) {
    return { kind: 'none', reason: 'malformed_policy' }
  }
  const idsOf = (entries) => entries.map(({ id }) => id)
  const contenders = candidates.filter((_, index) => {
    const { standing, selectable } = report.rows[index]
    return standing === 'frontier' || (standing === 'inconclusive' && selectable)
  })
  if (policy.chosenId !== null) {
    return report.rows.some(({ id, selectable }) => id === policy.chosenId && selectable)
      ? { kind: 'selected', id: policy.chosenId, reason: 'user_choice' }
      : { kind: 'ask', reason: 'choice_no_longer_valid', options: idsOf(contenders) }
  }
  if (contenders.length === 0) {
    return { kind: 'none', reason: 'no_eligible_candidate' }
  }
  const isMeasured = ({ id }) =>
    report.rows.some((row) => row.id === id && row.standing === 'frontier')
  if (contenders.length === 1 && isMeasured(contenders[0])) {
    return { kind: 'selected', id: contenders[0].id, reason: 'only_candidate' }
  }
  const { remaining, resolved } =
    policy.mode === 'order'
      ? narrowByOrder(comparison.metrics, policy.order, contenders)
      : { remaining: contenders, resolved: true }
  if (resolved && remaining.every(isMeasured)) {
    if (remaining.length === 1) {
      return { kind: 'selected', id: remaining[0].id, reason: 'configured_order' }
    }
    if (
      everyPairEqual(
        remaining,
        (left, right) => pairRelation(comparison.metrics, left, right).equal
      )
    ) {
      const ids = idsOf(remaining).sort()
      return {
        kind: 'selected',
        id: ids.includes(policy.incumbentId) ? policy.incumbentId : ids[0],
        reason: 'equivalent'
      }
    }
  }
  return {
    kind: 'ask',
    reason: policy.mode === 'order' ? 'order_unresolved' : 'choice_not_authorized',
    options: idsOf(remaining.length > 1 ? remaining : contenders)
  }
}

/** Groups comparable candidates. Null when a value is unrecorded, because that joins no cohort. */
export function comparisonBasisKey(basis) {
  const entries = Object.entries(basis)
  return entries.some(([, value]) => value === null)
    ? null
    : JSON.stringify(entries.sort(([left], [right]) => (left < right ? -1 : 1)))
}
