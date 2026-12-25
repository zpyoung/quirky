export const LIVE_RESOURCE_CONTRACT = 1
export const RESOURCE_ADDRESS_VERSION = 1
export const LIVE_RESOURCE_LIMITS = Object.freeze({ records: 1000, bytes: 524288 })

// No whitespace or slashes, so a title, message or path can't travel as an ID or reason.
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/
const HOST_ID = /^\S{1,256}$/
const PLUGIN_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/
// oxlint-disable-next-line no-control-regex -- keys must not carry control characters
const PROJECT_KEY = /^(?:project|folder):[^\x00\r\n]+$/
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const ADDRESS_KEYS = [
  'version',
  'hostId',
  'provider',
  'projectKey',
  'type',
  'keyspace',
  'key',
  'schema'
]
const CONDITION_KEYS = ['freshness', 'coverage', 'health']
const SNAPSHOT_KEYS = [...CONDITION_KEYS, 'kind', 'reset', 'cursor', 'records']
const CHANGE_KEYS = [...CONDITION_KEYS, 'kind', 'base', 'cursor', 'changed', 'removed']
const ENVELOPE_KEYS = ['contract', 'address']
const RESET_REASONS = ['epoch_changed', 'cursor_ahead', 'cursor_compacted', 'schema_changed']
const CLOSE_REASONS = [
  'released',
  'expired',
  'revoked',
  'missing',
  'replaced',
  'unsupported_version'
]

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(value, keys) {
  return (
    isObject(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value)
}

function isCount(value, minimum = 0) {
  return Number.isSafeInteger(value) && value >= minimum
}

function refused(reason) {
  return { ok: false, reason }
}

export function readResourceAddress(value) {
  if (isObject(value) && isCount(value.version) && value.version !== RESOURCE_ADDRESS_VERSION) {
    return refused('unsupported_version')
  }
  if (
    !hasExactKeys(value, ADDRESS_KEYS) ||
    value.version !== RESOURCE_ADDRESS_VERSION ||
    !matches(value.hostId, HOST_ID) ||
    !matches(value.provider, PLUGIN_KEY) ||
    !matches(value.projectKey, PROJECT_KEY) ||
    value.projectKey.length > 4096 ||
    !matches(value.type, TOKEN) ||
    !isCount(value.keyspace, 1) ||
    !matches(value.key, TOKEN) ||
    !isCount(value.schema, 1)
  ) {
    return refused('malformed')
  }
  return {
    ok: true,
    address: Object.fromEntries(ADDRESS_KEYS.map((key) => [key, value[key]]))
  }
}

export function resourceIdentity({ hostId, provider, projectKey, type, keyspace, key }) {
  return JSON.stringify([hostId, provider, projectKey, type, keyspace, key])
}

export function resolveResourceVersion(saved, offered, reader) {
  if (!reader.contracts.includes(LIVE_RESOURCE_CONTRACT)) {
    return refused('unsupported_client')
  }
  // Checked before the schema: the same key in a new keyspace is some other resource.
  if (saved && saved.keyspace !== offered.keyspace) {
    return refused('replaced')
  }
  const shared = offered.versions
    .filter(({ schema }) => reader.schemas.includes(schema))
    .sort((a, b) => b.schema - a.schema)
  const version = shared.find(({ schema }) => schema === saved?.schema) ?? shared[0]
  return version
    ? { ok: true, schema: version.schema, fields: version.fields }
    : refused('unsupported_version')
}

function isCursor(value) {
  return (
    hasExactKeys(value, ['schema', 'epoch', 'revision']) &&
    isCount(value.schema, 1) &&
    matches(value.epoch, TOKEN) &&
    isCount(value.revision)
  )
}

export function readResourceRequest(value) {
  if (
    !hasExactKeys(value, ['type', 'key', 'schema', 'since']) ||
    !matches(value.type, TOKEN) ||
    !matches(value.key, TOKEN) ||
    !isCount(value.schema, 1) ||
    (value.since !== null && !isCursor(value.since))
  ) {
    throw new Error('invalid_resource_request')
  }
  const { type, key, schema, since } = value
  return { type, key, schema, since }
}

const DATA_STATES = ['current', 'stale']
const NO_DATA_STATES = ['withheld', 'missing', 'unavailable']
const SOURCE_VIEW_KEYS = ['state', 'schema', 'revision', 'freshness', 'coverage', 'records']

function isSourceView(view) {
  return (
    (hasExactKeys(view, ['state']) && NO_DATA_STATES.includes(view.state)) ||
    (hasExactKeys(view, SOURCE_VIEW_KEYS) &&
      DATA_STATES.includes(view.state) &&
      isCount(view.schema, 1) &&
      isCount(view.revision) &&
      isFreshness(view.freshness) &&
      isCoverage(view.coverage) &&
      isRecordList(view.records))
  )
}

export function readDerivationRequest(value) {
  if (
    !hasExactKeys(value, ['type', 'key', 'schema', 'sources']) ||
    !matches(value.type, TOKEN) ||
    !matches(value.key, TOKEN) ||
    !isCount(value.schema, 1) ||
    !isObject(value.sources) ||
    !Object.entries(value.sources).every(([id, view]) => matches(id, TOKEN) && isSourceView(view))
  ) {
    throw new Error('invalid_resource_request')
  }
  const { type, key, schema, sources } = value
  return { type, key, schema, sources }
}

/** The same rules as the host's journal cursor, which a packed plugin can't import. */
export function resolveResourceResume({ epoch, revision, oldestRevision }, cursor) {
  if (cursor.epoch !== epoch) {
    return { ok: false, reset: 'epoch_changed' }
  }
  if (cursor.revision > revision) {
    return { ok: false, reset: 'cursor_ahead' }
  }
  if (cursor.revision < oldestRevision - 1) {
    return { ok: false, reset: 'cursor_compacted' }
  }
  return { ok: true, afterRevision: cursor.revision }
}

/** Every leaf a version declares, and every object on the way to one. */
function declaredPaths(fields) {
  const parents = fields.flatMap((field) => {
    const names = field.split('.')
    return names.slice(1).map((_name, index) => names.slice(0, index + 1).join('.'))
  })
  return { leaves: new Set(fields), parents: new Set(parents) }
}

function isDeclared(value, path, declared) {
  if (value === null) {
    return declared.leaves.has(path) || declared.parents.has(path)
  }
  if (Array.isArray(value)) {
    return (
      (declared.leaves.has(path) || declared.parents.has(path)) &&
      // An array inside an array has no path of its own to declare.
      value.every((item) => !Array.isArray(item) && isDeclared(item, path, declared))
    )
  }
  if (typeof value === 'object') {
    return declared.parents.has(path) && hasDeclaredFields(value, `${path}.`, declared)
  }
  return (
    declared.leaves.has(path) &&
    (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value))
  )
}

function hasDeclaredFields(value, prefix, declared) {
  return Object.entries(value).every(
    ([name, child]) => FIELD_NAME.test(name) && isDeclared(child, `${prefix}${name}`, declared)
  )
}

function isRecordList(records) {
  return (
    Array.isArray(records) &&
    records.every(
      (record) =>
        hasExactKeys(record, ['id', 'value']) && matches(record.id, TOKEN) && isObject(record.value)
    ) &&
    new Set(records.map(({ id }) => id)).size === records.length
  )
}

function isFreshness(freshness) {
  return (
    hasExactKeys(freshness, ['observedAt', 'staleAt']) &&
    isCount(freshness.observedAt) &&
    (freshness.staleAt === null || isCount(freshness.staleAt, freshness.observedAt))
  )
}

function isPathList(paths) {
  return Array.isArray(paths) && paths.every((path) => typeof path === 'string')
}

function isCoverage(coverage) {
  return (
    hasExactKeys(coverage, ['state', 'missing']) &&
    ['complete', 'partial'].includes(coverage.state) &&
    isPathList(coverage.missing) &&
    (coverage.state === 'partial' || coverage.missing.length === 0)
  )
}

function isCondition({ freshness, coverage, health }) {
  return (
    isFreshness(freshness) &&
    isCoverage(coverage) &&
    hasExactKeys(health, ['state', 'reason']) &&
    ['healthy', 'degraded', 'unreachable'].includes(health.state) &&
    (health.reason === null || matches(health.reason, TOKEN))
  )
}

function isSnapshotBody(frame) {
  return (
    isCondition(frame) &&
    isCursor(frame.cursor) &&
    (frame.reset === null || RESET_REASONS.includes(frame.reset)) &&
    isRecordList(frame.records)
  )
}

function isChangeBody(frame) {
  const { base, cursor, changed, removed } = frame
  return (
    isCondition(frame) &&
    isCursor(cursor) &&
    isCount(base) &&
    cursor.revision >= base &&
    isRecordList(changed) &&
    Array.isArray(removed) &&
    removed.every((id) => matches(id, TOKEN)) &&
    new Set([...removed, ...changed.map(({ id }) => id)]).size ===
      removed.length + changed.length &&
    // Without a new revision a reader could never tell that it missed these.
    (cursor.revision > base || (changed.length === 0 && removed.length === 0))
  )
}

/** Whether an answer carries only what its version declares, and little enough of it. */
function contentProblem(answer, records, missing, fields) {
  const declared = declaredPaths(fields)
  if (
    !records.every((record) => hasDeclaredFields(record.value, '', declared)) ||
    !missing.every((path) => declared.leaves.has(path) || declared.parents.has(path))
  ) {
    return 'undeclared_field'
  }
  const bytes = new TextEncoder().encode(JSON.stringify(answer)).length
  return bytes > LIVE_RESOURCE_LIMITS.bytes ? 'too_large' : null
}

export function readProviderFrame(value, { schema, fields, since }) {
  if (hasExactKeys(value, ['kind']) && value.kind === 'missing') {
    return { ok: true, frame: { kind: 'missing' } }
  }
  const isSnapshot =
    value?.kind === 'snapshot' && hasExactKeys(value, SNAPSHOT_KEYS) && isSnapshotBody(value)
  if (
    !isSnapshot &&
    !(value?.kind === 'change' && hasExactKeys(value, CHANGE_KEYS) && isChangeBody(value))
  ) {
    return refused('malformed')
  }
  if (value.cursor.schema !== schema) {
    return refused('wrong_schema')
  }
  const continues = isSnapshot
    ? (value.reset === null) === (since === null)
    : since !== null && value.base === since.revision && value.cursor.epoch === since.epoch
  if (!continues) {
    return refused('wrong_base')
  }
  const records = isSnapshot ? value.records : value.changed
  if (records.length + (value.removed?.length ?? 0) > LIVE_RESOURCE_LIMITS.records) {
    return refused('too_large')
  }
  const problem = contentProblem(value, records, value.coverage.missing, fields)
  return problem ? refused(problem) : { ok: true, frame: value }
}

export function readDerivation(value, { fields }) {
  if (
    !hasExactKeys(value, ['records', 'missing']) ||
    !isRecordList(value.records) ||
    !isPathList(value.missing)
  ) {
    return refused('malformed')
  }
  const { records, missing } = value
  if (records.length > LIVE_RESOURCE_LIMITS.records) {
    return refused('too_large')
  }
  const problem = contentProblem(value, records, missing, fields)
  return problem ? refused(problem) : { ok: true, derivation: { records, missing } }
}

function frameKeys(kind) {
  switch (kind) {
    case 'snapshot':
      return [...ENVELOPE_KEYS, 'expiresAt', ...SNAPSHOT_KEYS]
    case 'change':
      return [...ENVELOPE_KEYS, 'expiresAt', ...CHANGE_KEYS]
    case 'closed':
      return [...ENVELOPE_KEYS, 'kind', 'reason']
    default:
      return null
  }
}

function isFrameBody(frame) {
  if (frame.kind === 'closed') {
    return CLOSE_REASONS.includes(frame.reason)
  }
  const isBody = frame.kind === 'snapshot' ? isSnapshotBody : isChangeBody
  return isCount(frame.expiresAt) && isBody(frame)
}

function isResourceFrame(frame) {
  const keys = isObject(frame) ? frameKeys(frame.kind) : null
  return (
    keys !== null &&
    hasExactKeys(frame, keys) &&
    frame.contract === LIVE_RESOURCE_CONTRACT &&
    readResourceAddress(frame.address).ok &&
    isFrameBody(frame) &&
    (frame.kind === 'closed' || frame.address.schema === frame.cursor.schema)
  )
}

/** Why a frame can't follow the held view, or null when it can. */
function continuityProblem(held, { kind, cursor, reset, base }) {
  if (!held) {
    return kind === 'snapshot' ? null : 'gap'
  }
  if (kind === 'snapshot' && reset !== null) {
    // Two reads can finish out of order. Only `cursor_ahead` means that the provider went back.
    const isLate =
      reset !== 'cursor_ahead' &&
      cursor.schema === held.cursor.schema &&
      cursor.epoch === held.cursor.epoch &&
      cursor.revision < held.cursor.revision
    return isLate ? 'regressed' : null
  }
  if (cursor.schema !== held.cursor.schema) {
    return 'schema_changed'
  }
  if (cursor.epoch !== held.cursor.epoch) {
    return 'epoch_changed'
  }
  if (cursor.revision < held.cursor.revision) {
    return 'regressed'
  }
  if (kind === 'change' && base !== held.cursor.revision) {
    return cursor.revision === held.cursor.revision ? 'regressed' : 'gap'
  }
  return null
}

function recordsAfter(held, frame) {
  if (frame.kind === 'snapshot') {
    return new Map(frame.records.map(({ id, value }) => [id, value]))
  }
  const records = new Map(held.records)
  frame.removed.forEach((id) => records.delete(id))
  frame.changed.forEach(({ id, value }) => records.set(id, value))
  return records
}

export function applyResourceFrame(held, frame, { resource, schemas }) {
  const refuse = (reason) => ({ status: 'refused', reason })
  if (isObject(frame) && isCount(frame.contract) && frame.contract !== LIVE_RESOURCE_CONTRACT) {
    return refuse('unsupported_client')
  }
  if (!isResourceFrame(frame)) {
    return refuse('malformed')
  }
  const { address } = frame
  if (
    ['provider', 'projectKey', 'type', 'key'].some((part) => address[part] !== resource[part]) ||
    (held && address.hostId !== held.address.hostId)
  ) {
    return refuse('wrong_resource')
  }
  if (held && address.keyspace !== held.address.keyspace) {
    return refuse('replaced')
  }
  if (frame.kind === 'closed') {
    return { status: 'closed', reason: frame.reason }
  }
  if (!schemas.includes(address.schema)) {
    return refuse('unsupported_version')
  }
  const problem = continuityProblem(held, frame)
  if (problem) {
    return refuse(problem)
  }
  const records = recordsAfter(held, frame)
  if (records.size > LIVE_RESOURCE_LIMITS.records) {
    return refuse('too_large')
  }
  const { cursor, freshness, coverage, health, expiresAt } = frame
  return {
    status: 'updated',
    view: { address, cursor, records, freshness, coverage, health, expiresAt }
  }
}

export function resourceViewState({ expiresAt, health, freshness }, now) {
  if (now >= expiresAt) {
    return 'expired'
  }
  const isPastDue = freshness.staleAt !== null && now >= freshness.staleAt
  return isPastDue || health.state === 'unreachable' ? 'stale' : 'current'
}
