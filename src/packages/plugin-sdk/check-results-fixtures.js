const sha = (character) => character.repeat(64)
const HEAD = 'a'.repeat(40)
const NEXT_HEAD = 'b'.repeat(40)

const worktree = { kind: 'git-worktree', base: null, head: HEAD, changes: 'clean' }
const binding = {
  version: 1,
  checkId: 'verify:tests-pass',
  member: { key: 'service', host: 'local' },
  input: worktree,
  testDigest: sha('1'),
  configDigest: sha('2'),
  environment: 'snapshot:local',
  requirementRevision: null,
  grant: { id: 'lease-1', revision: '3' },
  attempt: 1
}
const passed = {
  ...binding,
  status: 'passed',
  reason: 'check_verified',
  observedAt: '2026-12-24T10:00:00.000Z',
  evidence: [{ id: 'gate-output-1', digest: sha('3') }]
}

function fixture(name, applicability, reasons, { recorded = {}, current = {} } = {}) {
  return {
    name,
    result: { ...passed, ...recorded },
    expected: { ...binding, ...current },
    applicability,
    reasons
  }
}

/** A case where the recorded and current bindings share one change. */
function bound(name, applicability, reasons, shared) {
  return fixture(name, applicability, reasons, { recorded: shared, current: shared })
}

const uncoercible = { toString: 1, valueOf: 1 }
const dirty = { ...worktree, changes: sha('4') }
const folder = { kind: 'folder-manifest', manifest: sha('5') }
const buffer = { kind: 'unsaved-buffer', buffer: sha('6') }
const unavailable = (reason) => ({ kind: 'unavailable', reason })
const changed = (name, reason, current) => fixture(name, 'stale', [reason], { current })
const status = (value, applicability, reason = null) =>
  fixture(
    `${value} status`,
    applicability,
    [`status_${value}`, ...(reason === null ? [] : [reason])],
    { recorded: { status: value, reason } }
  )

/** Data only, so every consumer of check results runs the same cases. */
export const CHECK_RESULT_FIXTURES = [
  fixture('clean worktree', 'applies', []),
  bound('dirty worktree with a content digest', 'applies', [], { input: dirty }),
  bound('folder manifest', 'applies', [], { input: folder }),
  bound('unsaved buffer', 'applies', [], { input: buffer }),
  // A reconnect makes a new session, which no binding names.
  bound('remote member after a reconnect', 'applies', [], {
    member: { key: 'service', host: 'ssh:build-box' }
  }),
  changed('late pass after a commit', 'input_changed', {
    input: { ...worktree, head: NEXT_HEAD }
  }),
  changed('late pass after an uncommitted edit', 'input_changed', { input: dirty }),
  fixture('edited folder file', 'stale', ['input_changed'], {
    recorded: { input: folder },
    current: { input: { ...folder, manifest: sha('7') } }
  }),
  fixture('saved file after a buffer check', 'stale', ['input_changed'], {
    recorded: { input: buffer },
    current: { input: folder }
  }),
  changed('changed test', 'test_changed', { testDigest: sha('8') }),
  changed('changed configuration', 'config_changed', { configDigest: sha('8') }),
  changed('changed environment', 'environment_changed', { environment: 'snapshot:other' }),
  changed('changed requirement', 'requirement_changed', { requirementRevision: '2' }),
  changed('changed grant', 'grant_changed', { grant: { id: 'lease-1', revision: '4' } }),
  changed('withdrawn grant', 'grant_changed', { grant: null }),
  changed('newer attempt', 'attempt_superseded', { attempt: 2 }),
  fixture('another member', 'not-certifying', ['member_mismatch'], {
    current: { member: { key: 'web', host: 'local' } }
  }),
  fixture('another check', 'not-certifying', ['check_mismatch'], {
    current: { checkId: 'verify:shell' }
  }),
  fixture('revoked access', 'unavailable', ['current_input_unavailable', 'scope_denied'], {
    current: { input: unavailable('scope_denied') }
  }),
  fixture(
    'unsupported old peer',
    'unavailable',
    ['current_input_unavailable', 'peer_unsupported'],
    {
      current: { input: unavailable('peer_unsupported') }
    }
  ),
  fixture(
    'dirty content never digested',
    'unavailable',
    ['current_input_unavailable', 'dirty_content_unknown'],
    { current: { input: unavailable('dirty_content_unknown') } }
  ),
  fixture(
    'folder without a manifest or Git',
    'unavailable',
    [
      'recorded_input_unavailable',
      'folder_manifest_unknown',
      'current_input_unavailable',
      'folder_manifest_unknown'
    ],
    {
      recorded: { input: unavailable('folder_manifest_unknown') },
      current: { input: unavailable('folder_manifest_unknown') }
    }
  ),
  bound('unknown environment', 'unavailable', ['environment_unknown'], { environment: null }),
  bound('unknown test definition', 'unavailable', ['test_unknown'], { testDigest: null }),
  fixture('stale mark about other inputs', 'stale', ['input_changed'], {
    recorded: { status: 'stale' },
    current: { input: dirty }
  }),
  // Wire JSON can hold objects that throw when turned into a string or a property key.
  fixture('input kind that is not text', 'unavailable', ['malformed_result'], {
    recorded: { input: { kind: uncoercible } }
  }),
  fixture('observation time that is not text', 'unavailable', ['malformed_result'], {
    recorded: { observedAt: uncoercible }
  }),
  fixture('newer result version', 'unavailable', ['unsupported_version'], {
    recorded: { version: 2 }
  }),
  fixture('raw log beside the result', 'unavailable', ['malformed_result'], {
    recorded: { log: 'FAIL src/app.test.ts' }
  }),
  fixture('command as an evidence reference', 'unavailable', ['malformed_result'], {
    recorded: { evidence: [{ id: 'pnpm test --token secret', digest: null }] }
  }),
  fixture('too many evidence references', 'unavailable', ['malformed_result'], {
    recorded: {
      evidence: Array.from({ length: 17 }, (_, index) => ({ id: `e${index}`, digest: null }))
    }
  }),
  status('failed', 'not-certifying', 'check_failed'),
  status('pending', 'not-certifying'),
  status('canceled', 'not-certifying', 'cancelled'),
  status('skipped', 'not-certifying', 'owner_waived'),
  status('unavailable', 'unavailable', 'check_cannot_run'),
  fixture('marked stale', 'stale', ['marked_stale'], { recorded: { status: 'stale' } })
]

/** What Pipelines records for one passing check, so other consumers read a produced value. */
export const PIPELINE_GATE_RESULT = {
  version: 1,
  checkId: 'verify:tests-pass',
  member: { key: 'service', host: 'local' },
  input: worktree,
  testDigest: '928254c4e71025dd3a77a0a628c12d53e1e296d18597b4f95a138e4eb846f473',
  configDigest: '96e3f506ab91968e749a3585348c9e5d14ff572c94b16005b73faba1003657b4',
  environment: 'snapshot:local',
  requirementRevision: null,
  grant: { id: 'lease-1', revision: '1' },
  attempt: 1,
  status: 'passed',
  reason: 'check_verified',
  observedAt: '2026-12-24T10:00:00.000Z',
  evidence: [
    {
      id: 'gate_09e06287ae07b3af391ddfe268d17889',
      digest: '839a0bf06650ec6b1cf8a35a4fd7c22ba0dd8ae7435ee09580af29ec1347af5c'
    }
  ]
}
