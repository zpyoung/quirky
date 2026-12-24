export const CHECK_RESULT_VERSION = 1
export const CHECK_EVIDENCE_LIMIT = 16
export const CHECK_STATUSES = [
  'passed',
  'failed',
  'pending',
  'canceled',
  'skipped',
  'unavailable',
  'stale'
]

const DIGEST = /^[0-9a-f]{64}$/
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
// No whitespace, so a command or log line can't travel as a reason or reference.
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/
const BINDING_KEYS = [
  'version',
  'checkId',
  'member',
  'input',
  'testDigest',
  'configDigest',
  'environment',
  'requirementRevision',
  'grant',
  'attempt'
]
const RESULT_KEYS = [...BINDING_KEYS, 'status', 'reason', 'observedAt', 'evidence']
const INPUT_FIELDS = {
  'git-worktree': {
    base: (value) => value === null || matches(value, OID),
    head: (value) => matches(value, OID),
    changes: (value) => value === 'clean' || matches(value, DIGEST)
  },
  'folder-manifest': { manifest: (value) => matches(value, DIGEST) },
  'unsaved-buffer': { buffer: (value) => matches(value, DIGEST) },
  unavailable: { reason: (value) => matches(value, TOKEN) }
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value)
}

function isName(value) {
  // oxlint-disable-next-line no-control-regex -- names must not carry control characters
  return typeof value === 'string' && value.length <= 4096 && /^[^\x00-\x1f\x7f]+$/.test(value)
}

function hasExactKeys(value, keys) {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

function nullable(value, pattern) {
  return value === null || matches(value, pattern)
}

function isInput(input) {
  const fields =
    typeof input?.kind === 'string' && Object.hasOwn(INPUT_FIELDS, input.kind)
      ? INPUT_FIELDS[input.kind]
      : null
  return (
    fields !== null &&
    hasExactKeys(input, ['kind', ...Object.keys(fields)]) &&
    Object.entries(fields).every(([key, valid]) => valid(input[key]))
  )
}

function isBinding(value) {
  return (
    isName(value.checkId) &&
    hasExactKeys(value.member, ['key', 'host']) &&
    isName(value.member.key) &&
    isName(value.member.host) &&
    isInput(value.input) &&
    nullable(value.testDigest, DIGEST) &&
    nullable(value.configDigest, DIGEST) &&
    nullable(value.environment, TOKEN) &&
    nullable(value.requirementRevision, TOKEN) &&
    (value.grant === null ||
      (hasExactKeys(value.grant, ['id', 'revision']) &&
        matches(value.grant.id, TOKEN) &&
        matches(value.grant.revision, TOKEN))) &&
    Number.isSafeInteger(value.attempt) &&
    value.attempt >= 1
  )
}

function isEvidence(evidence) {
  return (
    Array.isArray(evidence) &&
    evidence.length <= CHECK_EVIDENCE_LIMIT &&
    evidence.every(
      (entry) =>
        hasExactKeys(entry, ['id', 'digest']) &&
        matches(entry.id, TOKEN) &&
        nullable(entry.digest, DIGEST)
    )
  )
}

/** Returns why a value can't be read, or null when it can. */
function readProblem(value, keys, name) {
  if (typeof value?.version === 'number' && value.version !== CHECK_RESULT_VERSION) {
    return 'unsupported_version'
  }
  const valid =
    hasExactKeys(value, keys) &&
    value.version === CHECK_RESULT_VERSION &&
    isBinding(value) &&
    (keys !== RESULT_KEYS ||
      (CHECK_STATUSES.includes(value.status) &&
        nullable(value.reason, TOKEN) &&
        typeof value.observedAt === 'string' &&
        value.observedAt.length <= 64 &&
        !Number.isNaN(Date.parse(value.observedAt)) &&
        isEvidence(value.evidence)))
  return valid ? null : `malformed_${name}`
}

function unknownCoverage(recorded, expected) {
  const reasons = []
  for (const [side, value] of [
    ['recorded', recorded],
    ['current', expected]
  ]) {
    if (value.input.kind === 'unavailable') {
      reasons.push(`${side}_input_unavailable`, value.input.reason)
    }
  }
  for (const [field, reason] of [
    ['testDigest', 'test_unknown'],
    ['configDigest', 'config_unknown'],
    ['environment', 'environment_unknown']
  ]) {
    if (recorded[field] === null || expected[field] === null) {
      reasons.push(reason)
    }
  }
  return reasons
}

function inputKey({ kind, base, head, changes, manifest, buffer }) {
  return JSON.stringify([kind, base, head, changes, manifest, buffer])
}

function changedBindings(recorded, expected) {
  return [
    [inputKey(recorded.input) !== inputKey(expected.input), 'input_changed'],
    [recorded.testDigest !== expected.testDigest, 'test_changed'],
    [recorded.configDigest !== expected.configDigest, 'config_changed'],
    [recorded.environment !== expected.environment, 'environment_changed'],
    [recorded.requirementRevision !== expected.requirementRevision, 'requirement_changed'],
    [
      recorded.grant?.id !== expected.grant?.id ||
        recorded.grant?.revision !== expected.grant?.revision,
      'grant_changed'
    ],
    [recorded.attempt !== expected.attempt, 'attempt_superseded']
  ].flatMap(([changed, reason]) => (changed ? [reason] : []))
}

function verdict(applicability, reasons) {
  return { applicability, reasons }
}

export function assessCheckResult(result, expected) {
  const problem =
    readProblem(result, RESULT_KEYS, 'result') ?? readProblem(expected, BINDING_KEYS, 'expectation')
  if (problem) {
    return verdict('unavailable', [problem])
  }
  if (result.checkId !== expected.checkId) {
    return verdict('not-certifying', ['check_mismatch'])
  }
  if (result.member.key !== expected.member.key || result.member.host !== expected.member.host) {
    return verdict('not-certifying', ['member_mismatch'])
  }
  const unknown = unknownCoverage(result, expected)
  if (unknown.length > 0) {
    return verdict('unavailable', unknown)
  }
  const changed = changedBindings(result, expected)
  if (changed.length > 0) {
    return verdict('stale', changed)
  }
  if (result.status === 'passed') {
    return verdict('applies', [])
  }
  // Last, so `marked_stale` says the withdrawn result is about these inputs.
  if (result.status === 'stale') {
    return verdict('stale', ['marked_stale'])
  }
  return verdict(result.status === 'unavailable' ? 'unavailable' : 'not-certifying', [
    `status_${result.status}`,
    ...(result.reason === null ? [] : [result.reason])
  ])
}
