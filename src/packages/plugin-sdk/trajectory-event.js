import { CHECK_STATUSES } from './check-results.js'
import { DIGEST, TOKEN, matches, nullable, record } from './wire-values.js'

export const TRAJECTORY_VERSION = 1
export const TRAJECTORY_RECOVERY_VERSION = 1
export const TRAJECTORY_CONTEXT_VERSION = 1
export const TRAJECTORY_BATCH_LIMIT = 256
export const TRAJECTORY_REFERENCE_LIMIT = 16

const MODEL = /^[A-Za-z0-9][A-Za-z0-9:._/@[\]-]{0,127}$/
const REASON = /^[a-z][a-z0-9_]{0,63}$/
const CURRENCY = /^[A-Z]{3}$/
const MICROS = /^-?\d{1,31}$/
// Date.parse alone accepts free text in parentheses.
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/
const LINKED_ORIGINS = ['fork', 'reset', 'retry', 'child']

const text = (pattern) => (value) => matches(value, pattern)
const oneOf = (values) => (value) => values.includes(value)
const known = (valid) => (value) => isTrajectoryUnknown(value) || valid(value)
// spread, because `every` skips a hole, which canonical JSON can't encode
const list = (valid) => (value) =>
  Array.isArray(value) && value.length <= TRAJECTORY_REFERENCE_LIMIT && [...value].every(valid)
const integer = (minimum) => (value) => Number.isSafeInteger(value) && value >= minimum

const isUnknownRecord = record({ unknown: text(REASON) })

export function isTrajectoryUnknown(value) {
  return isUnknownRecord(value)
}

const token = text(TOKEN)

export function isTrajectoryIdentifier(value) {
  return token(value)
}

const count = known(integer(0))
const reference = record({ id: token, digest: nullable(text(DIGEST)) })
const outcome = known(
  oneOf(['success', 'failure', 'cancellation', 'timeout', 'interruption', 'superseded'])
)
const model = known(record({ provider: known(token), id: text(MODEL) }))
const attemptReference = record({ host: token, session: token, run: token, attempt: token })
const isTime = (value) => text(TIME)(value) && !Number.isNaN(Date.parse(value))

const linkedOrigin = record({
  kind: oneOf(LINKED_ORIGINS),
  parent: attemptReference,
  at: known(token)
})
const rootOrigin = record({ kind: oneOf(['new', 'resume']) })

const ENVELOPE = {
  version: oneOf([TRAJECTORY_VERSION]),
  id: token,
  revision: integer(1),
  source: record({ id: token, epoch: token, sequence: known(integer(1)) }),
  observedAt: known(isTime),
  scope: record({
    project: token,
    host: token,
    objectiveRevision: known(nullable(token)),
    session: token,
    run: token,
    attempt: token,
    branch: known(nullable(token)),
    turn: known(nullable(token))
  }),
  actor: record({
    kind: oneOf(['user', 'agent', 'subagent', 'host', 'unknown']),
    id: known(nullable(token))
  }),
  span: token,
  parentSpan: known(nullable(token)),
  provenance: record({
    producer: token,
    producerVersion: known(token),
    basis: oneOf(['observed', 'imported', 'inferred'])
  }),
  snapshot: known(nullable(reference)),
  coverage: record({
    status: oneOf(['complete', 'partial', 'unknown']),
    missing: list(text(REASON))
  }),
  type: (value) => typeof value === 'string'
}

const tool = { call: token, name: known(token) }
const child = { child: known(attemptReference) }

const BODIES = {
  launch: record({
    ...ENVELOPE,
    agent: token,
    model,
    origin: (value) => linkedOrigin(value) || rootOrigin(value)
  }),
  usage: record({
    ...ENVELOPE,
    inference: token,
    model,
    retryOf: known(nullable(token)),
    charge: known(oneOf(['new', 'replayed'])),
    tokens: record({
      input: count,
      output: count,
      cacheRead: count,
      cacheWrite: count,
      reasoning: count
    }),
    cost: known(
      record({
        currency: text(CURRENCY),
        micros: text(MICROS),
        quality: oneOf(['reported', 'estimated', 'partial'])
      })
    )
  }),
  tool: phased({
    started: { ...tool, retryOf: known(nullable(token)) },
    ended: { ...tool, outcome, durationMs: count }
  }),
  child: phased({ started: child, ended: { ...child, outcome } }),
  task: phased({ parked: { task: token }, woken: { task: token } }),
  edit: record({
    ...ENVELOPE,
    file: known(token),
    change: known(oneOf(['created', 'modified', 'deleted', 'renamed'])),
    addedLines: count,
    removedLines: count
  }),
  check: record({
    ...ENVELOPE,
    check: token,
    status: oneOf(CHECK_STATUSES),
    evidence: list(reference)
  }),
  compaction: record({
    ...ENVELOPE,
    trigger: known(oneOf(['automatic', 'manual'])),
    tokensBefore: count,
    tokensAfter: count,
    outcome
  }),
  intervention: record({
    ...ENVELOPE,
    action: oneOf(['approve', 'deny', 'answer', 'steer', 'stop', 'override'])
  }),
  settlement: record({ ...ENVELOPE, target: oneOf(['turn', 'attempt', 'run']), outcome })
}

function phased(phases) {
  const bodies = Object.fromEntries(
    Object.entries(phases).map(([phase, fields]) => [
      phase,
      record({ ...ENVELOPE, phase: oneOf([phase]), ...fields })
    ])
  )
  return (value) =>
    typeof value.phase === 'string' &&
    Object.hasOwn(bodies, value.phase) &&
    bodies[value.phase](value)
}

const isRecovery = record(
  { version: oneOf([TRAJECTORY_RECOVERY_VERSION]) },
  {
    operation: token,
    owner: record({ task: token, holder: known(nullable(token)), generation: count }),
    checkpoint: reference,
    signal: record({ id: token, kind: token }),
    interruption: record({
      cause: text(REASON),
      effect: known(oneOf(['applied', 'not-applied']))
    }),
    reconciliation: record({
      supersedes: list(token),
      receipt: known(nullable(reference))
    }),
    replay: record({ of: known(token) })
  }
)

const isContext = record(
  { version: oneOf([TRAJECTORY_CONTEXT_VERSION]) },
  {
    request: record({
      segments: list(
        record(
          {
            part: oneOf(['tools', 'system', 'pins', 'compaction', 'conversation']),
            fingerprint: token,
            characters: count
          },
          { loose: token }
        )
      ),
      messages: count,
      shared: known(record({ with: token, messages: count, characters: count })),
      evicted: list(token)
    }),
    result: record({
      kind: oneOf(['read', 'recall']),
      output: known(token),
      source: known(token),
      revision: known(token),
      characters: count
    })
  }
)

/** Optional blocks with a version of their own. A newer one is unknown, and the event stays. */
const BLOCKS = {
  recovery: {
    version: TRAJECTORY_RECOVERY_VERSION,
    valid: isRecovery,
    unsupported: { unknown: 'unsupported_recovery_version' }
  },
  context: {
    version: TRAJECTORY_CONTEXT_VERSION,
    valid: isContext,
    unsupported: { unknown: 'unsupported_context_version' }
  }
}

export const TRAJECTORY_CAPABILITIES = {
  eventVersions: [TRAJECTORY_VERSION],
  recoveryVersions: [TRAJECTORY_RECOVERY_VERSION],
  contextVersions: [TRAJECTORY_CONTEXT_VERSION],
  types: Object.keys(BODIES),
  history: true
}

function hasSettledClaim(event) {
  if (typeof event.recovery?.interruption?.effect === 'string') {
    return true
  }
  return event.type === 'check'
    ? event.status !== 'unavailable' && event.status !== 'pending'
    : Object.hasOwn(event, 'outcome') && !isTrajectoryUnknown(event.outcome)
}

function isConsistent(event) {
  const { origin, scope } = event
  if (event.parentSpan === event.span) {
    return false
  }
  if (event.provenance.basis === 'inferred' && hasSettledClaim(event)) {
    return false
  }
  if (event.coverage.status === 'complete' && event.coverage.missing.length > 0) {
    return false
  }
  if (event.type === 'settlement' && event.target === 'turn' && typeof scope.turn !== 'string') {
    return false
  }
  if (event.type === 'usage' && event.recovery?.replay && event.charge === 'new') {
    return false
  }
  if (
    (event.context?.request && event.type !== 'usage') ||
    (event.context?.result && !(event.type === 'tool' && event.phase === 'ended'))
  ) {
    return false
  }
  return !(
    event.type === 'launch' &&
    LINKED_ORIGINS.includes(origin.kind) &&
    origin.parent.host === scope.host &&
    origin.parent.run === scope.run &&
    origin.parent.attempt === scope.attempt
  )
}

/** Versions other than 1 keep these fields in place, so a skip can still be counted. */
function readPosition(value) {
  const { project, host } = value.scope ?? {}
  return token(value.id) && ENVELOPE.source(value.source) && token(project) && token(host)
    ? {
        id: value.id,
        project,
        host,
        source: value.source.id,
        epoch: value.source.epoch,
        sequence: value.source.sequence
      }
    : null
}

export function readTrajectoryEvent(value) {
  if (typeof value?.version === 'number' && value.version !== TRAJECTORY_VERSION) {
    return { status: 'skipped', reason: 'unsupported_version', position: readPosition(value) }
  }
  const malformed = { status: 'rejected', reason: 'malformed_event' }
  if (typeof value?.type !== 'string' || !Object.hasOwn(BODIES, value.type)) {
    return malformed
  }
  const event = { ...value }
  const blocks = {}
  for (const [name, { version, valid, unsupported }] of Object.entries(BLOCKS)) {
    if (Object.hasOwn(value, name)) {
      const block = value[name]
      delete event[name]
      blocks[name] =
        typeof block?.version === 'number' && block.version !== version ? unsupported : block
      if (!isTrajectoryUnknown(blocks[name]) && !valid(blocks[name])) {
        return malformed
      }
    }
  }
  if (!BODIES[value.type](event)) {
    return malformed
  }
  Object.assign(event, blocks)
  return isConsistent(event) ? { status: 'read', event } : malformed
}

function offered(value) {
  const versions = (entries) => (list(integer(1))(entries) ? entries : [])
  return {
    eventVersions: versions(value?.eventVersions),
    recoveryVersions: versions(value?.recoveryVersions),
    contextVersions: versions(value?.contextVersions),
    types: Array.isArray(value?.types) ? value.types.slice(0, 64).filter(token) : [],
    history: value?.history === true
  }
}

function highestShared(left, right) {
  return left.reduce(
    (best, version) =>
      right.includes(version) && (best === null || version > best) ? version : best,
    null
  )
}

export function negotiateTrajectory(offer, need) {
  const source = offered(offer)
  const reader = offered(need)
  const eventVersion = highestShared(source.eventVersions, reader.eventVersions)
  const reported = eventVersion === null ? [] : source.types
  const block = (name) => (eventVersion === null ? null : highestShared(source[name], reader[name]))
  return {
    eventVersion,
    recoveryVersion: block('recoveryVersions'),
    contextVersion: block('contextVersions'),
    types: reader.types.filter((type) => reported.includes(type)),
    unreported: reader.types.filter((type) => !reported.includes(type)),
    history: eventVersion !== null && source.history && reader.history
  }
}
