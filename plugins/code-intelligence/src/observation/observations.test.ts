import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { observedWorkspace } from '../fixtures/observed-workspace'
import {
  attributesOf,
  exportOf,
  recordedBy,
  recordedSpan,
  spanId,
  TRACE_ID
} from '../fixtures/recorded-spans'
import { observedName } from './run-binding'

const TEXT = exportOf(recordedBy([recordedSpan(1)]))

it('takes no byte of an export before the owner says yes', async () => {
  const { host, owner, call, binding } = observedWorkspace({
    files: { 'traces/run.json': TEXT }
  })
  const asked = await call('request_observations', { binding })
  expect(asked).toMatchObject({ status: 'ok', state: 'requested', approvedAt: null })
  const [question] = owner.state.open.values()
  expect(question).toMatchObject({ floor: 'scope-change' })
  expect(question?.question).toContain('Run ci-4821 in ci, commit aaaaaaaaaaaa, workspace w1.')

  const { approvalId } = asked
  const file = { approvalId, export: { relativePath: 'traces/run.json' } }
  for (const input of [file, { approvalId, export: { text: TEXT } }]) {
    expect(await call('import_observations', input)).toMatchObject({
      status: 'refused',
      reason: 'awaiting_owner'
    })
  }
  expect(host.state.opened).toBe(0)
  expect(await call('read_observations', { approvalId })).toMatchObject({
    status: 'unavailable',
    reason: 'awaiting_owner'
  })

  owner.answer('approve')
  expect(await call('import_observations', file)).toMatchObject({
    status: 'imported',
    receipt: { accepted: 1 }
  })
  expect(host.state.reads).toEqual(['traces/run.json'])
  expect(host.state.pinned.size).toBe(0)
})

it('asks once, keeps a no, and never lets an old yes answer a new question', async () => {
  const declined = observedWorkspace()
  const input = { binding: declined.binding }
  await declined.call('request_observations', input)
  declined.owner.answer('reject')
  for (let time = 0; time < 2; time += 1) {
    expect(await declined.call('request_observations', input)).toMatchObject({
      state: 'declined',
      binding: null
    })
  }
  expect(declined.owner.state.asked).toBe(1)

  const { owner, call, approve, binding } = observedWorkspace()
  const approvalId = await approve()
  await call('import_observations', { approvalId, export: { text: TEXT } })
  await call('erase_observations', { approvalId })
  const again = await call('request_observations', { binding })
  expect(again).toMatchObject({ state: 'requested' })
  expect(again.approvalId).not.toBe(approvalId)
  expect(owner.state.asked).toBe(2)
  expect(await call('import_observations', { approvalId, export: { text: TEXT } })).toMatchObject({
    status: 'refused',
    reason: 'erased'
  })
})

it('puts an open question again after a restart, and takes back one that was stopped', async () => {
  const { owner, call, binding, tend } = observedWorkspace()
  const { approvalId } = await call('request_observations', { binding })
  owner.restart()
  await tend()
  expect(owner.state.open.size).toBe(1)
  expect(await call('stop_observations', { approvalId })).toMatchObject({ state: 'stopped' })
  expect(owner.state.open.size).toBe(0)

  const headless = observedWorkspace()
  headless.owner.state.available = false
  expect(await headless.call('request_observations', { binding: headless.binding })).toMatchObject({
    status: 'unavailable',
    reason: 'owner_unavailable'
  })
})

it.each([
  ['a host that takes acknowledgements', { 'ownerApprovals.acknowledge': 1 }],
  ['an older host', {}]
])('confirms each answer to %s, also one that came too late', async (_host, contracts) => {
  const { owner, call, binding, approve } = observedWorkspace({ contracts })
  const approvalId = await approve()
  expect(owner.state.unconfirmed.size).toBe(1)
  expect(await call('import_observations', { approvalId, export: { text: TEXT } })).toMatchObject({
    status: 'imported'
  })
  expect(owner.state.unconfirmed.size).toBe(0)

  const { approvalId: late } = await call('request_observations', {
    binding: { ...binding, run: 'ci-4822' }
  })
  owner.answer('approve')
  expect(await call('stop_observations', { approvalId: late })).toMatchObject({ state: 'stopped' })
  expect(owner.state.unconfirmed.size).toBe(0)
})

it('keeps, returns and stores nothing that the program wrote', async () => {
  const { call, approve, storedBytes } = observedWorkspace()
  const approvalId = await approve()
  const markers: string[] = []
  const marker = (place: string): string => {
    markers.push(`secret-${place}`)
    return `secret-${place}`
  }
  const leaky = recordedSpan(
    1,
    {
      'quirky.operation.id': marker('operation'),
      'quirky.step.id': marker('step'),
      'quirky.source.digest': 'c'.repeat(64),
      'quirky.source.symbol': marker('symbol'),
      'http.request.header.authorization': marker('header'),
      'db.statement': marker('statement'),
      'code.file.path': `/Users/${marker('path')}/app.ts`,
      [marker('key')]: 'value'
    },
    {
      name: marker('name'),
      traceState: `vendor=${marker('state')}`,
      status: { code: 2, message: marker('message') },
      events: [
        {
          name: 'exception',
          attributes: attributesOf({ 'exception.stacktrace': marker('stack') })
        }
      ],
      links: [
        { traceId: TRACE_ID, spanId: spanId(9), attributes: attributesOf({ to: marker('link') }) }
      ]
    }
  )
  const malformed = [
    recordedSpan(2, { 'quirky.operation.id': `/Users/${marker('operation-path')}` }),
    recordedSpan(3, {}, { parentSpanId: marker('parent') }),
    { ...recordedSpan(4), spanId: marker('id') },
    marker('not-a-span')
  ]
  const text = exportOf(
    recordedBy([leaky, ...malformed], {
      'service.instance.id': marker('instance'),
      'process.command_args': marker('arguments')
    }),
    recordedBy([recordedSpan(5, { 'quirky.step.id': marker('other-run') })], {
      'quirky.run.id': marker('other-run-id')
    })
  )
  const answers: unknown[] = [
    await call('import_observations', { approvalId, export: { text } }),
    await call('import_observations', { approvalId, export: { text: `{"a": ${marker('json')}}` } }),
    await call('observation_status', { approvalId }),
    await call('read_observations', { approvalId })
  ]
  expect(answers).toMatchObject([
    { status: 'partial', receipt: { accepted: 1, rejected: 4, foreign: 1 } },
    { status: 'refused', reason: 'malformed_export' },
    { approvals: [{ summary: { held: 1, refused: { malformed_event: 4 } } }] },
    { spans: [{ status: 'error', gaps: ['missing_link'] }] }
  ])
  expect(markers.length).toBeGreaterThan(18)
  const stored = storedBytes()
  // The approved run is stored as text, so this search does reach the rows.
  expect(stored).toContain('ci-4821')
  for (const one of markers) {
    expect(JSON.stringify(answers), one).not.toContain(one)
    expect(stored, one).not.toContain(one)
  }
})

it('counts a sampled, reordered and repeated trace once and shows its holes', async () => {
  const { host, call, approve } = observedWorkspace()
  const approvalId = await approve()
  const spans = [
    recordedSpan(1, { 'quirky.operation.id': 'refresh-catalog' }),
    recordedSpan(2, {}, { parentSpanId: spanId(1) }),
    recordedSpan(
      5,
      {},
      { parentSpanId: spanId(4), links: [{ traceId: TRACE_ID, spanId: spanId(2) }] }
    )
  ]
  const newer = recordedBy([recordedSpan(3), recordedSpan(6)], { 'quirky.observation.version': 2 })
  const declared = { 'quirky.sampling.ratio': 0.5, 'quirky.coverage.expected': 9 }
  const text = exportOf(newer, recordedBy([spans[2], spans[0], spans[1]], declared))
  const reordered = exportOf(recordedBy(spans.toReversed(), declared), newer)
  const summary = {
    held: 3,
    refused: { unsupported_version: 2, malformed_event: 0, revision_conflict: 0 },
    missingParents: 1,
    streams: [{ held: 3, expected: 9, sampling: 0.5, missing: [{ from: 3, to: 4 }] }]
  }
  for (const [delivery, receipt] of [
    [text, { accepted: 3, duplicate: 0, skipped: 2 }],
    [text, { accepted: 0, duplicate: 3, skipped: 2 }],
    [reordered, { accepted: 0, duplicate: 3, skipped: 2 }]
  ] as const) {
    expect(
      await call('import_observations', { approvalId, export: { text: delivery } })
    ).toMatchObject({ status: 'partial', receipt })
    expect(await call('observation_status', { approvalId })).toMatchObject({
      approvals: [{ summary }],
      capacity: { held: 5 }
    })
  }
  const page = await call('read_observations', { approvalId })
  expect(page).toMatchObject({ status: 'ok', provenance: { basis: 'imported' }, cursor: null })
  const operation = observedName(host.projectKey, 'operation', 'refresh-catalog')
  expect(page.spans).toHaveLength(3)
  expect(page.spans).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sequence: 1, operation, parent: null, durationMicros: 2000 }),
      expect.objectContaining({ sequence: 2, operation: null, gaps: [] }),
      expect.objectContaining({ sequence: 5, gaps: ['missing_parent'] })
    ])
  )

  const changed = exportOf(recordedBy([recordedSpan(1, {}, { status: { code: 2 } })], declared))
  expect(
    await call('import_observations', { approvalId, export: { text: changed } })
  ).toMatchObject({ receipt: { accepted: 0, conflicts: 1 } })
  expect(await call('read_observations', { approvalId })).toEqual(page)
})

it('pages through spans, and starts over when more arrive', async () => {
  const { call, approve } = observedWorkspace()
  const approvalId = await approve()
  const importing = (...numbers: number[]) =>
    call('import_observations', {
      approvalId,
      export: { text: exportOf(recordedBy(numbers.map((number) => recordedSpan(number)))) }
    })
  await importing(1, 2, 3)
  const first = await call('read_observations', { approvalId, limit: 2 })
  const rest = await call('read_observations', { approvalId, limit: 2, cursor: first.cursor })
  expect(rest.cursor).toBeNull()
  const whole = await call('read_observations', { approvalId })
  expect([first.spans, rest.spans].flat()).toEqual(whole.spans)
  expect(whole.spans).toHaveLength(3)
  await importing(4)
  expect(
    await call('read_observations', { approvalId, limit: 2, cursor: first.cursor })
  ).toMatchObject({ status: 'stale' })
})

it.each([
  ['git', 'commit', 'a'.repeat(40)],
  ['folder', 'manifest', 'f'.repeat(64)]
] as const)(
  'survives a reconnect, stops, erases and purges the spans of a %s build',
  async (kind, build, digest) => {
    const text = exportOf(recordedBy([recordedSpan(1)], { 'quirky.build.digest': digest }))
    const observed = observedWorkspace({ kind, files: { 'traces/run.json': text } })
    const { directory, host, owner, run, call, approve, restart, storedBytes } = observed
    const approvalId = await approve()
    const imported = {
      approvalId,
      export: { relativePath: 'traces/run.json' }
    }
    // A paired client loses the reply, the host restarts, and the client sends the same again.
    const paired = () => host.context(directory, 'paired-device')
    await run('import_observations', imported, paired())
    restart(() => owner.restart())
    expect(await run('import_observations', imported, paired())).toMatchObject({
      value: { status: 'imported', receipt: { accepted: 0, duplicate: 1 } }
    })
    const before = await call('read_observations', { approvalId })
    expect(before).toMatchObject({ binding: { build: { kind: build, digest } }, spans: [{}] })

    expect(await call('stop_observations', { approvalId })).toMatchObject({ state: 'stopped' })
    expect(await call('import_observations', imported)).toMatchObject({ reason: 'stopped' })
    expect(await call('read_observations', { approvalId })).toEqual(before)

    expect(await call('erase_observations', { approvalId })).toMatchObject({
      approvals: [
        { state: 'erased', binding: null, erased: { because: 'requested', deletion: 'done' } }
      ],
      capacity: { held: 0 }
    })
    expect(await call('read_observations', { approvalId })).toMatchObject({ reason: 'erased' })
    expect(storedBytes()).not.toContain('ci-4821')

    const second = await approve()
    await call('import_observations', { ...imported, approvalId: second })
    expect(storedBytes()).toContain('ci-4821')
    // The grant ends while the plugin is off. Its first call removes what is left.
    restart(() => {
      host.state.granted = false
    })
    await expect(call('read_observations', { approvalId: second })).rejects.toThrow('scope_denied')
    expect(storedBytes()).not.toContain('ci-4821')
    host.state.granted = true
    expect(await call('observation_status', {})).toMatchObject({ approvals: [] })
  }
)

it('ends every read at once and says so while the disk still has the bytes', async () => {
  const { directory, call, approve, storedBytes } = observedWorkspace()
  const approvalId = await approve()
  await call('import_observations', { approvalId, export: { text: TEXT } })
  const reader = new DatabaseSync(join(directory, 'code-observations.db'), { readOnly: true })
  onTestFinished(() => reader.close())
  reader.exec('BEGIN')
  reader.prepare('SELECT COUNT(*) FROM observations').get()
  expect(await call('erase_observations', { approvalId: 'all' })).toMatchObject({
    approvals: [{ erased: { deletion: 'pending' } }]
  })
  expect(await call('read_observations', { approvalId })).toMatchObject({ reason: 'erased' })
  reader.exec('ROLLBACK')
  expect(await call('observation_status', { approvalId })).toMatchObject({
    approvals: [{ erased: { deletion: 'done' } }]
  })
  expect(storedBytes()).not.toContain('ci-4821')
})

it('erases spans when their time is over and forgets the approval later', async () => {
  const { clock, call, approve } = observedWorkspace()
  const approvalId = await approve({ keepDays: 2 })
  await call('import_observations', { approvalId, export: { text: TEXT } })
  const day = 24 * 60 * 60 * 1000
  clock.now += 2 * day - 1
  expect(await call('read_observations', { approvalId })).toMatchObject({ status: 'ok' })
  clock.now += 1
  expect(await call('observation_status', {})).toMatchObject({
    approvals: [{ erased: { because: 'expired' } }],
    capacity: { held: 0 }
  })
  clock.now += 30 * day
  expect(await call('read_observations', { approvalId })).toMatchObject({
    reason: 'approval_not_found'
  })
})

it.each([
  ['stop_observations', 'stopped'],
  ['erase_observations', 'erased']
])('drops an import that %s overtakes, and takes one at a time', async (tool, state) => {
  const { host, call, approve } = observedWorkspace({ files: { 'traces/run.json': TEXT } })
  const approvalId = await approve()
  const seen: unknown[] = []
  host.state.beforeRead = async () => {
    seen.push(await call('import_observations', { approvalId, export: { text: TEXT } }))
    await call(tool, { approvalId })
  }
  expect(
    await call('import_observations', { approvalId, export: { relativePath: 'traces/run.json' } })
  ).toMatchObject({ status: 'refused', reason: 'approval_ended' })
  expect(seen).toMatchObject([{ status: 'refused', reason: 'busy' }])
  expect(await call('observation_status', { approvalId })).toMatchObject({
    approvals: [{ state }],
    capacity: { held: 0 }
  })
})

it('answers another project as if the approval were not there', async () => {
  const { run, call, approve, binding, stranger } = observedWorkspace()
  const approvalId = await approve()
  await call('import_observations', { approvalId, export: { text: TEXT } })
  const other = await stranger()
  const missing = { value: { status: 'unavailable', reason: 'approval_not_found' } }
  for (const id of [approvalId, 'e'.repeat(32)]) {
    expect(await run('read_observations', { approvalId: id }, other)).toMatchObject(missing)
    expect(await run('erase_observations', { approvalId: id }, other)).toMatchObject(missing)
    expect(
      await run('import_observations', { approvalId: id, export: { text: TEXT } }, other)
    ).toMatchObject({ value: { status: 'refused', reason: 'approval_not_found' } })
  }
  expect(await run('request_observations', { binding }, other)).toMatchObject({
    value: { status: 'unavailable', reason: 'workspace_not_found' }
  })
  expect(await run('observation_status', {}, other)).toMatchObject({
    value: { approvals: [], capacity: { held: 0 } }
  })
  expect(await call('read_observations', { approvalId })).toMatchObject({ spans: [{}] })
})

it('stops at its limits and says what it left out', async () => {
  const large = exportOf(recordedBy([1, 2, 3].map((number) => recordedSpan(number))))
  const { call, approve } = observedWorkspace({
    files: { 'traces/run.json': `${large}${' '.repeat(4096)}` },
    limits: { projectSpans: 2, exportBytes: 4096, approvalExports: 1 }
  })
  const approvalId = await approve()
  expect(
    await call('import_observations', { approvalId, export: { relativePath: 'traces/run.json' } })
  ).toMatchObject({ status: 'refused', reason: 'oversized_export' })
  expect(
    await call('import_observations', { approvalId, export: { text: ' '.repeat(4097) } })
  ).toMatchObject({ status: 'refused', reason: 'oversized_export' })
  for (const receipt of [
    { accepted: 2, duplicate: 0, dropped: 1 },
    { accepted: 0, duplicate: 2, dropped: 1 }
  ]) {
    expect(
      await call('import_observations', { approvalId, export: { text: large } })
    ).toMatchObject({ status: 'partial', receipt })
  }
  expect(await call('import_observations', { approvalId, export: { text: TEXT } })).toMatchObject({
    status: 'refused',
    reason: 'too_many_exports'
  })
})

it('keeps no program instance without a span, and counts the holes it leaves out', async () => {
  const { call, approve } = observedWorkspace()
  const approvalId = await approve()
  const empty = ['a', 'b', 'c'].map((id) => recordedBy([], { 'service.instance.id': id }))
  const every = Array.from({ length: 12 }, (_, at) => recordedSpan(2 * at + 2))
  await call('import_observations', {
    approvalId,
    export: { text: exportOf(...empty, recordedBy(every)) }
  })
  const { approvals } = await call('observation_status', { approvalId })
  expect(approvals).toMatchObject([
    {
      summary: {
        streams: [
          {
            held: 12,
            missing: Array.from({ length: 10 }, (_, at) => ({ from: 2 * at + 1, to: 2 * at + 1 })),
            omittedMissing: 2
          }
        ],
        omittedStreams: 0
      }
    }
  ])
})

it('keeps few traces of erased approvals', async () => {
  const { clock, owner, call, binding } = observedWorkspace({ limits: { projectApprovals: 2 } })
  const asked: unknown[] = []
  for (let time = 0; time < 4; time += 1) {
    clock.now += 1
    const { approvalId } = await call('request_observations', { binding })
    asked.push(approvalId)
    await call('erase_observations', { approvalId })
  }
  const { approvals } = await call('observation_status', {})
  expect(approvals).toMatchObject([{ approvalId: asked[2] }, { approvalId: asked[3] }])
  expect(owner.state.open.size).toBe(0)
})

it('refuses a commit as the build of a folder', async () => {
  const { owner, call, binding } = observedWorkspace({ kind: 'folder' })
  const build = { kind: 'commit', digest: 'a'.repeat(40) }
  expect(await call('request_observations', { binding: { ...binding, build } })).toMatchObject({
    status: 'unavailable',
    reason: 'no_revisions'
  })
  expect(owner.state.asked).toBe(0)
})
