const PROJECT = 'project:service'
const OBSERVED_AT = 1_766_570_400_000
const V1_FIELDS = ['title', 'status']
const V2_FIELDS = [...V1_FIELDS, 'cost.micros', 'cost.currency', 'reviewer', 'steps.name']
const V1 = { schema: 1, fields: V1_FIELDS }
const V2 = { schema: 2, fields: V2_FIELDS }

export const BUILD_RESOURCE_DECLARATION = {
  type: 'build',
  keyspace: 1,
  handler: 'live.build',
  versions: [V1, V2],
  consumers: ['lab.build-board']
}

export const SAVED_BUILD_ADDRESS = {
  version: 1,
  hostId: 'local',
  provider: 'lab.builds',
  projectKey: PROJECT,
  type: 'build',
  keyspace: 1,
  key: 'bld_7f3a',
  schema: 1
}

const reader = (schemas, contracts = [1]) => ({ contracts, schemas })
const offer = (versions, keyspace = 1) => ({ keyspace, versions })
const address = (name, outcome, changes = {}) => ({
  name,
  saved: SAVED_BUILD_ADDRESS,
  offered: offer([V1, V2]),
  reader: reader([1, 2]),
  outcome,
  ...changes
})
const { key: _key, ...withoutKey } = SAVED_BUILD_ADDRESS

/** Data only, so every host, store and reader runs the same cases. */
export const RESOURCE_ADDRESS_FIXTURES = [
  address('compatible reload keeps the saved version', { schema: 1 }),
  address(
    'saved version was dropped but the reader knows a newer one',
    { schema: 2 },
    {
      offered: offer([V2])
    }
  ),
  address(
    'reader updated past the saved version',
    { schema: 2 },
    {
      reader: reader([2])
    }
  ),
  address(
    'breaking schema change the reader does not know',
    { reason: 'unsupported_version' },
    {
      offered: offer([{ schema: 3, fields: ['title'] }])
    }
  ),
  address(
    'keys that changed meaning',
    { reason: 'replaced' },
    {
      offered: offer([V1, V2], 2)
    }
  ),
  address(
    'changed keys with an unknown schema',
    { reason: 'replaced' },
    {
      offered: offer([{ schema: 3, fields: ['title'] }], 2)
    }
  ),
  address(
    'client without this contract',
    { reason: 'unsupported_client' },
    {
      reader: reader([1, 2], [])
    }
  ),
  address(
    'client that only knows a newer contract',
    { reason: 'unsupported_client' },
    {
      reader: reader([1, 2], [2])
    }
  ),
  address(
    'newer address format',
    { reason: 'unsupported_version' },
    {
      saved: { ...SAVED_BUILD_ADDRESS, version: 2, region: 'eu' }
    }
  ),
  address('address without a key', { reason: 'malformed' }, { saved: withoutKey }),
  address(
    'display name saved in the address',
    { reason: 'malformed' },
    {
      saved: { ...SAVED_BUILD_ADDRESS, title: 'Nightly' }
    }
  ),
  address(
    'display name used as the key',
    { reason: 'malformed' },
    {
      saved: { ...SAVED_BUILD_ADDRESS, key: 'Nightly build' }
    }
  ),
  address(
    'cursor saved in the address',
    { reason: 'malformed' },
    {
      saved: { ...SAVED_BUILD_ADDRESS, cursor: { schema: 1, epoch: 'e1', revision: 4 } }
    }
  )
]

const condition = {
  freshness: { observedAt: OBSERVED_AT, staleAt: null },
  coverage: { state: 'complete', missing: [] },
  health: { state: 'healthy', reason: null }
}
const cursor = (revision, changes = {}) => ({ schema: 1, epoch: 'e1', revision, ...changes })
const record = (id, status, more = {}) => ({ id, value: { title: `Build ${id}`, status, ...more } })
const providerChange = {
  ...condition,
  kind: 'change',
  base: 4,
  cursor: cursor(6),
  changed: [record('linux', 'passed')],
  removed: []
}

export const PROVIDER_SNAPSHOT = {
  ...condition,
  kind: 'snapshot',
  reset: null,
  cursor: cursor(4),
  records: [record('linux', 'running')]
}

const asV2 = (more) => ({
  ...PROVIDER_SNAPSHOT,
  cursor: cursor(4, { schema: 2 }),
  records: [record('linux', 'running', more)]
})
const first = { ...V1, since: null }
const later = { ...V1, since: cursor(4) }
const provided = (name, outcome, request, value) => ({ name, outcome, request, value })

export const PROVIDER_FRAME_FIXTURES = [
  provided('version 1 snapshot', 'accepted', first, PROVIDER_SNAPSHOT),
  provided(
    'version 2 snapshot',
    'accepted',
    { ...V2, since: null },
    asV2({ cost: { micros: 1200, currency: null }, reviewer: null, steps: [{ name: 'compile' }] })
  ),
  provided('resource that is gone', 'accepted', first, { kind: 'missing' }),
  provided('change that skips revisions', 'accepted', later, providerChange),
  provided('refresh with nothing changed', 'accepted', later, {
    ...providerChange,
    cursor: cursor(4),
    changed: []
  }),
  provided('snapshot that says why the cursor failed', 'accepted', later, {
    ...PROVIDER_SNAPSHOT,
    reset: 'epoch_changed',
    cursor: cursor(1, { epoch: 'e2' })
  }),
  provided('partial coverage', 'accepted', first, {
    ...PROVIDER_SNAPSHOT,
    coverage: { state: 'partial', missing: ['status'] }
  }),
  provided('version 2 field in version 1', 'undeclared_field', first, {
    ...PROVIDER_SNAPSHOT,
    records: [record('linux', 'running', { reviewer: 'ada' })]
  }),
  provided('version 2 field in a change', 'undeclared_field', later, {
    ...providerChange,
    changed: [record('linux', 'passed', { cost: { micros: 1200 } })]
  }),
  provided('name of a version 2 field with no value', 'undeclared_field', first, {
    ...PROVIDER_SNAPSHOT,
    records: [record('linux', 'running', { cost: {} })]
  }),
  provided('version 2 field named as missing', 'undeclared_field', first, {
    ...PROVIDER_SNAPSHOT,
    coverage: { state: 'partial', missing: ['cost.micros'] }
  }),
  provided(
    'private field inside a declared one',
    'undeclared_field',
    { ...V2, since: null },
    asV2({ cost: { micros: 1200, account: 'internal' } })
  ),
  provided(
    'object where a single value was declared',
    'undeclared_field',
    { ...V2, since: null },
    asV2({ reviewer: { email: 'ada@example.com' } })
  ),
  provided('answer for another version', 'wrong_schema', { ...V2, since: null }, PROVIDER_SNAPSHOT),
  provided('unexplained snapshot', 'wrong_base', later, PROVIDER_SNAPSHOT),
  provided('change nobody asked for', 'wrong_base', first, providerChange),
  provided('change on another base', 'wrong_base', later, { ...providerChange, base: 5 }),
  provided('change from another epoch', 'wrong_base', later, {
    ...providerChange,
    cursor: cursor(6, { epoch: 'e2' })
  }),
  provided('changed records without a new revision', 'malformed', later, {
    ...providerChange,
    cursor: cursor(4)
  }),
  provided('record that is changed and removed', 'malformed', later, {
    ...providerChange,
    removed: ['linux']
  }),
  provided('error text beside the records', 'malformed', first, {
    ...PROVIDER_SNAPSHOT,
    error: 'ENOENT /Users/ada/service'
  }),
  provided('error text as a health reason', 'malformed', first, {
    ...PROVIDER_SNAPSHOT,
    health: { state: 'unreachable', reason: 'ENOENT /Users/ada/service' }
  }),
  provided('too many records', 'too_large', first, {
    ...PROVIDER_SNAPSHOT,
    records: Array.from({ length: 1001 }, (_, index) => record(`r${index}`, 'queued'))
  }),
  provided('too many bytes', 'too_large', first, {
    ...PROVIDER_SNAPSHOT,
    records: [record('linux', 'x'.repeat(524_288))]
  })
]

const envelope = {
  contract: 1,
  address: SAVED_BUILD_ADDRESS,
  expiresAt: OBSERVED_AT + 300_000
}
const snapshot = { ...envelope, ...PROVIDER_SNAPSHOT }
const change = { ...envelope, ...providerChange }
const nextChange = {
  ...change,
  base: 6,
  cursor: cursor(7),
  changed: [record('mac', 'running')],
  removed: ['linux']
}
const closed = (reason) => ({
  contract: 1,
  address: SAVED_BUILD_ADDRESS,
  kind: 'closed',
  reason
})
const { version: _version, hostId: _hostId, schema: _schema, ...located } = SAVED_BUILD_ADDRESS
const { keyspace: _keyspace, ...resource } = located
const expected = { resource, schemas: [1] }
const stream = (name, frames, outcomes, view, schemas = expected.schemas) => ({
  name,
  expected: { resource, schemas },
  frames,
  outcomes,
  view
})
const held = { revision: 4, records: { linux: PROVIDER_SNAPSHOT.records[0].value } }
const replacement = { revision: 1, records: { linux: record('linux', 'queued').value } }
const restarted = {
  ...snapshot,
  cursor: cursor(1, { epoch: 'e2' }),
  records: [record('linux', 'queued')]
}
const moved = (changes) => ({ ...SAVED_BUILD_ADDRESS, ...changes })

export const RESOURCE_FRAME_FIXTURES = [
  stream(
    'snapshot, then changes in order',
    [snapshot, change, nextChange],
    Array(3).fill('updated'),
    {
      revision: 7,
      records: { mac: record('mac', 'running').value }
    }
  ),
  stream('missed change', [snapshot, nextChange], ['updated', 'gap'], held),
  stream('change before any snapshot', [change], ['gap'], null),
  stream('repeated change', [snapshot, change, change], ['updated', 'updated', 'regressed'], {
    revision: 6,
    records: { linux: record('linux', 'passed').value }
  }),
  stream('late older snapshot', [snapshot, change, snapshot], ['updated', 'updated', 'regressed'], {
    revision: 6,
    records: { linux: record('linux', 'passed').value }
  }),
  stream(
    'change from a replaced provider generation',
    [snapshot, { ...change, cursor: cursor(6, { epoch: 'e2' }) }],
    ['updated', 'epoch_changed'],
    held
  ),
  stream(
    'snapshot from another generation without a reset',
    [snapshot, restarted],
    ['updated', 'epoch_changed'],
    held
  ),
  stream(
    'explicit reset',
    [snapshot, { ...restarted, reset: 'epoch_changed' }],
    ['updated', 'updated'],
    replacement
  ),
  stream(
    'late older reset',
    [snapshot, change, { ...snapshot, reset: 'cursor_compacted' }],
    ['updated', 'updated', 'regressed'],
    { revision: 6, records: { linux: record('linux', 'passed').value } }
  ),
  stream(
    'provider that went back to an older revision',
    [snapshot, change, { ...snapshot, reset: 'cursor_ahead' }],
    Array(3).fill('updated'),
    held
  ),
  stream(
    'unknown schema',
    [
      {
        ...snapshot,
        address: moved({ schema: 3 }),
        cursor: cursor(4, { schema: 3 })
      }
    ],
    ['unsupported_version'],
    null
  ),
  stream(
    'version switch without a reset',
    [snapshot, { ...change, address: moved({ schema: 2 }), cursor: cursor(6, { schema: 2 }) }],
    ['updated', 'schema_changed'],
    held,
    [1, 2]
  ),
  stream(
    'address and cursor disagree on the schema',
    [{ ...snapshot, cursor: cursor(4, { schema: 2 }) }],
    ['malformed'],
    null,
    [1, 2]
  ),
  stream(
    'another project',
    [snapshot, { ...change, address: moved({ projectKey: 'project:other' }) }],
    ['updated', 'wrong_resource'],
    held
  ),
  stream(
    'another resource of the same type',
    [{ ...snapshot, address: moved({ key: 'bld_0000' }) }],
    ['wrong_resource'],
    null
  ),
  stream(
    'same key on another host',
    [snapshot, { ...change, address: moved({ hostId: 'ssh:build-box' }) }],
    ['updated', 'wrong_resource'],
    held
  ),
  stream(
    'same key after the keys changed meaning',
    [snapshot, { ...snapshot, address: moved({ keyspace: 2 }), reset: 'epoch_changed' }],
    ['updated', 'replaced'],
    held
  ),
  stream('newer contract', [{ ...snapshot, contract: 2, lanes: [] }], ['unsupported_client'], null),
  stream(
    'malformed patch',
    [
      snapshot,
      { ...change, changed: [{ id: 'linux', op: 'replace', path: '/status' }] },
      { ...change, changed: { linux: record('linux', 'passed').value } },
      { ...change, base: '4' },
      { ...change, removed: ['linux'] },
      { ...change, expiresAt: null }
    ],
    ['updated', ...Array(5).fill('malformed')],
    held
  ),
  stream('revoked grant', [snapshot, closed('revoked')], ['updated', 'closed'], null),
  stream(
    'removed capability',
    [snapshot, closed('revoked'), change],
    ['updated', 'closed', 'gap'],
    null
  ),
  stream('released view', [snapshot, closed('released')], ['updated', 'closed'], null),
  stream(
    'close with free text',
    [snapshot, { ...closed('revoked'), message: 'Ada removed you from Service' }],
    ['updated', 'malformed'],
    held
  )
]
