import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { z } from 'zod'
import {
  APP,
  entryOf,
  NOTES,
  nextOperation,
  PAGE,
  PAIRED,
  prepareResourceCommands
} from './fixtures/command-caller'
import { SourceTree } from './fixtures/source-tree'
import { sha256 } from './frozen-input'
import { storesOf } from './project-stores'
import type { ResourceEntry, ResourceSource } from './resource-entry'
import { openResourcesDb } from './store/resources-db'

const { host, call } = prepareResourceCommands()
const MAIN = 'worktree:repo-app::/work/app'
const REPORT = 'docs/report.md'
const text = 'First line\nSecond line\nThird line\n'

let tree: SourceTree
beforeEach(() => {
  tree = new SourceTree().commit({ [REPORT]: text, 'docs/a.md': 'A', 'src/app.ts': 'app()\n' })
  host.snapshots.open.mockImplementation(tree.snapshots.open)
  host.snapshots.list.mockImplementation(tree.snapshots.list)
  host.snapshots.read.mockImplementation(tree.snapshots.read)
  host.snapshots.close.mockImplementation(tree.snapshots.close)
})

const copySchema = z.object({
  id: z.string(),
  state: z.string(),
  revision: z.string(),
  digest: z.string(),
  contentDigest: z.string(),
  source: z.record(z.string(), z.unknown())
})
const answerSchema = z.object({
  ok: z.literal(true),
  value: z.object({ status: z.string(), copy: copySchema })
})
const readSchema = z.object({ value: z.object({ text: z.string().nullable() }) })

function inStores<T>(work: (stores: ReturnType<typeof storesOf>) => T): T {
  const db = openResourcesDb(host.directory)
  try {
    return work(storesOf(db, APP))
  } finally {
    db.close()
  }
}
const seed = (
  source: ResourceSource,
  more: Partial<Pick<ResourceEntry, 'excerpt' | 'visibility' | 'provenance'>> = {}
): string =>
  inStores(({ resources }) => {
    const provenance = { savedFrom: 'desktop' as const }
    const input = { source, label: null, provenance, visibility: 'agents' as const, ...more }
    return resources.save(input).subjectId
  })
const named = (name: string) => ({ identity: JSON.stringify([name]), name })
const file = (
  path: string,
  more: { lines?: { start: number; end: number; digest: string } } = {}
) => seed({ kind: 'project-path', ...named(path), path, item: 'file', ...more })
const folder = (path: string) =>
  seed({ kind: 'project-path', ...named(path), path, item: 'folder' })

const request = (id: string, more: object = {}) => ({
  projectKey: APP,
  operationId: nextOperation(),
  id,
  expectedBindingRevision: 1,
  workspaceId: MAIN,
  ...more
})
const freeze = (id: string, more: object = {}) => call('inputs.freeze', request(id, more))
const copied = async (id: string, more: object = {}) =>
  answerSchema.parse(await freeze(id, more)).value
const textOf = async (id: string) =>
  readSchema.parse(await call('inputs.read', { projectKey: APP, id })).value.text
const share = (id: string, expectedRevision: number, visibility: string) =>
  call('resources.share', {
    projectKey: APP,
    operationId: nextOperation(),
    id,
    expectedRevision,
    visibility
  })
const list = (input: object = {}, caller?: typeof PAIRED) =>
  call('inputs.list', { projectKey: APP, ...input }, caller)
const nothingSaved = () => {
  expect(inStores(({ inputs }) => inputs.list({ limit: 1 }, 0).total)).toBe(0)
  expect([...tree.open.keys()]).toEqual([])
}

it('copies a whole file with the commit it was at, and says whether it differed from it', async () => {
  const id = file(REPORT)
  const { status, copy } = await copied(id)
  expect(status).toBe('saved')
  expect(copy).toMatchObject({
    state: 'kept',
    revision: `git:${tree.head}:${copy.digest}`,
    contentDigest: sha256(text),
    source: { workspace: MAIN, headCommit: tree.head, uncommitted: false, lines: null }
  })
  expect(copy.digest).not.toBe(copy.contentDigest)
  expect(await textOf(copy.id)).toBe(text)

  tree.files.set(REPORT, `${text}Fourth line`)
  const later = (await copied(id)).copy
  expect(later).toMatchObject({ source: { headCommit: tree.head, uncommitted: true } })
  expect(later.revision).not.toBe(copy.revision)
  expect(await textOf(copy.id)).toBe(text)
  expect([...tree.open.keys()]).toEqual([])
})

it('copies nothing when a file changes while it is read, or a commit comes in between', async () => {
  const id = file(REPORT)
  const { read, open } = tree.snapshots
  host.snapshots.read.mockImplementationOnce(async (input) => {
    const page = await read(input)
    tree.files.set(REPORT, 'Something else')
    return page
  })
  expect(await freeze(id)).toMatchObject({ ok: false, code: 'copy_changed' })
  nothingSaved()

  host.snapshots.open.mockImplementationOnce(async (input) => {
    const opened = await open(input)
    tree.head = 'b'.repeat(40)
    return opened
  })
  expect(await freeze(id)).toMatchObject({ ok: false, code: 'copy_changed' })
  nothingSaved()
  expect((await copied(id)).copy.source).toMatchObject({ headCommit: 'b'.repeat(40) })
})

it('copies a folder as one text that says where each file ends', async () => {
  const id = folder('docs')
  tree.files.set('docs/sub/empty.md', '')
  const { copy } = await copied(id)
  expect(await textOf(copy.id)).toBe(
    [
      '=== "docs/a.md" (1 line, no final newline) ===\nA\n',
      `=== "${REPORT}" (3 lines) ===\n${text}`,
      '=== "docs/sub/empty.md" (0 lines) ===\n'
    ].join('')
  )
  expect(copy.source).toMatchObject({ coverage: { files: 3, omitted: {} }, uncommitted: true })

  tree.files.set('src/app.ts', 'changed()\n')
  expect(await copied(id)).toMatchObject({ status: 'exists', copy: { id: copy.id } })
  tree.files.set('docs/a.md', 'B')
  const later = await copied(id)
  expect(later.status).toBe('saved')
  expect(later.copy.revision).not.toBe(copy.revision)
  expect(await textOf(copy.id)).toContain('\nA\n')
})

it('asks before it leaves files of a folder out, and asks again when it is another number', async () => {
  const id = folder('docs')
  tree.omitted = { secret: 1, binary: 2 }
  const first = request(id)
  expect(await call('inputs.freeze', first)).toEqual({
    ok: false,
    code: 'partial_source',
    message: expect.any(String),
    omitted: { secret: 1, binary: 2 }
  })
  nothingSaved()
  tree.omitted = { secret: 1, binary: 3 }
  expect(await freeze(id, { accept: { omitted: 3 } })).toMatchObject({
    code: 'partial_source',
    omitted: { secret: 1, binary: 3 }
  })
  const { copy } = await copied(id, { accept: { omitted: 4 } })
  expect(copy.source).toMatchObject({ coverage: { omitted: { secret: 1, binary: 3 } } })
  // The refusal left no receipt, so its ID can still save once nothing is left out.
  tree.omitted = {}
  expect(answerSchema.parse(await call('inputs.freeze', first)).value.status).toBe('saved')
})

it('keeps one copy when the answer was lost, even after the file and the resource are gone', async () => {
  const id = file(REPORT)
  const first = request(id)
  const { value } = answerSchema.parse(await call('inputs.freeze', first))
  tree.files.clear()
  expect(await call('inputs.freeze', first)).toMatchObject({ ok: true, value })
  await call('resources.unlink', {
    projectKey: APP,
    operationId: nextOperation(),
    id,
    expectedRevision: 1
  })
  expect(await call('inputs.freeze', first)).toMatchObject({
    ok: true,
    value: { status: 'saved', copy: { id: value.copy.id, state: 'kept', hasResource: false } }
  })
  expect(await list()).toMatchObject({ value: { total: 1 } })

  const { id: copyId } = value.copy
  await call('inputs.delete', { projectKey: APP, operationId: nextOperation(), id: copyId })
  expect(await call('inputs.freeze', first)).toMatchObject({
    value: { copy: { state: 'deleted' } }
  })
})

it.each([
  ['secret', 'copy_protected'],
  ['oversized', 'copy_too_large'],
  ['binary', 'copy_unreadable'],
  ['generated', 'copy_unreadable'],
  ['link', 'copy_unreadable'],
  ['unsupported', 'copy_unreadable'],
  ['changed', 'copy_changed'],
  ['unreadable', 'file_unavailable'],
  ['unavailable', 'file_unavailable']
])('refuses a single file that is left out as %s', async (reason, code) => {
  const id = file(REPORT)
  tree.files.delete(REPORT)
  tree.omitted = { [reason]: 1 }
  expect(await freeze(id)).toMatchObject({ ok: false, code })
  nothingSaved()
})

it.each([
  ['peer_unsupported', 'copy_remote'],
  ['not_found', 'file_unavailable'],
  ['too_many_handles', 'copy_failed']
] as const)('says why the host has no snapshot: %s', async (reason, code) => {
  host.snapshots.open.mockResolvedValue({ status: 'unavailable', reason })
  expect(await freeze(file(REPORT))).toMatchObject({ ok: false, code })
})

it('copies saved lines only while they read as they did when they were saved', async () => {
  const lines = { start: 2, end: 3, digest: sha256('Second line\nThird line') }
  const id = file(REPORT, { lines })
  const { copy } = await copied(id)
  expect(await textOf(copy.id)).toBe('Second line\nThird line')
  expect(copy.source).toMatchObject({ lines: { start: 2, end: 3 } })
  tree.files.set(REPORT, `New first line\n${text}`)
  expect(await freeze(id)).toMatchObject({ ok: false, code: 'lines_changed' })
})

it('does not guess at the commit when there is none or it cannot be read', async () => {
  const { open } = tree.snapshots
  const id = file(REPORT)
  host.snapshots.open.mockImplementation(async (input) =>
    input.tree === 'head' ? { status: 'unavailable', reason: 'timed_out' } : open(input)
  )
  expect((await copied(id)).copy.source).toMatchObject({
    headCommit: tree.head,
    uncommitted: null
  })
  tree.head = null
  const { copy } = await copied(id)
  expect(copy.source).toMatchObject({ headCommit: null, uncommitted: null })
  expect(copy.revision).toBe(`git:unborn:${copy.digest}`)
})

it('reads one checkout, and only of this project', async () => {
  const id = file(REPORT)
  const other = 'worktree:repo-app::/work/fix'
  host.files.inspect.mockResolvedValueOnce({
    results: [
      {
        state: 'ambiguous',
        item: 'file',
        workspaces: [
          { workspaceId: MAIN, name: 'app' },
          { workspaceId: other, name: 'fix' }
        ]
      }
    ]
  })
  expect(await freeze(id, { workspaceId: undefined })).toMatchObject({
    code: 'choose_checkout',
    checkouts: [
      { workspaceKey: MAIN, name: 'app' },
      { workspaceKey: other, name: 'fix' }
    ]
  })
  host.files.inspect.mockResolvedValueOnce({
    results: [
      { state: 'available', item: 'file', workspaces: [{ workspaceId: MAIN, name: 'app' }] }
    ]
  })
  expect((await copied(id, { workspaceId: undefined })).copy.source).toMatchObject({
    workspace: MAIN
  })
  host.snapshots.open.mockClear()
  expect(await freeze(id, { workspaceId: 'worktree:repo-twin::/work/twin' })).toMatchObject({
    code: 'unknown_workspace'
  })
  expect(host.snapshots.open).not.toHaveBeenCalled()
})

it('refuses text that is too large, holds a credential or is not text, and saves nothing', async () => {
  const cases = [
    ['x'.repeat(24_000), 'copy_too_large'],
    ['\n'.repeat(12_000), 'copy_too_large'],
    [`token = "ghp_${'a1B2'.repeat(9)}"`, 'credentials_refused'],
    ['\u001b[2Jgone', 'copy_unreadable']
  ]
  const id = file(REPORT)
  for (const [contents, code] of cases) {
    tree.files.set(REPORT, contents)
    expect(await freeze(id)).toMatchObject({ ok: false, code })
  }
  nothingSaved()
  tree.files.set(REPORT, 'x'.repeat(23_998))
  expect((await copied(id)).status).toBe('saved')
})

it('copies kept text without asking anyone, and only links to what has none', async () => {
  const snippet = seed({ kind: 'snippet', ...named('Checks'), text: 'Run the checks' })
  const chat = seed({ kind: 'chat', ...named('Chat') }, { excerpt: 'We chose SQLite' })
  expect(await textOf((await copied(snippet)).copy.id)).toBe('Run the checks')
  const { copy } = await copied(chat)
  expect(copy.revision).toBe(`binding:1:${copy.digest}`)
  expect(await textOf(copy.id)).toBe('We chose SQLite')

  const links: ResourceSource[] = [
    { kind: 'link', ...named('Guide'), url: PAGE },
    { kind: 'chat', ...named('Without text') },
    { kind: 'external-item', ...named('Budget'), item: 'file', handle: 'aGFuZGxl' },
    {
      kind: 'record',
      ...named('Run 4'),
      pluginKey: 'quirky.pipelines',
      recordType: 'run',
      recordId: 'run-4',
      recordRevision: null
    }
  ]
  for (const source of links) {
    expect(await freeze(seed(source))).toMatchObject({ code: 'copy_reference_only' })
  }
  expect(host.snapshots.open).not.toHaveBeenCalled()
  expect(host.requests.send).not.toHaveBeenCalled()
})

it('says whether kept text is all of what was picked, as far as anyone noted', async () => {
  const picked = (
    kind: 'chat' | 'terminal',
    excerptShortened?: boolean
  ): Pick<ResourceEntry, 'provenance'> => ({
    provenance: { savedFrom: 'desktop', capturedFrom: kind, excerptShortened }
  })
  const terminal = seed({ kind: 'snippet', ...named('Log'), text: 'Log' }, picked('terminal', true))
  const chat = (name: string, shortened?: boolean) =>
    seed({ kind: 'chat', ...named(name) }, { excerpt: name, ...picked('chat', shortened) })
  const typed = seed({ kind: 'snippet', ...named('Mine'), text: 'Mine' })
  const kept = []
  for (const id of [terminal, chat('A', true), chat('B', false), chat('C'), typed]) {
    kept.push((await copied(id)).copy.source.keptText)
  }
  expect(kept).toEqual(['start', 'start', 'whole', 'unknown', 'whole'])
})

it('leaves nothing of an unnamed snippet behind once its copy and the snippet are gone', async () => {
  const words = 'Staging door code is 4417, ask Priya'
  const { entry } = entryOf(
    await call('resources.save', {
      projectKey: APP,
      operationId: nextOperation(),
      target: { kind: 'snippet', text: words },
      label: null
    })
  )
  await share(entry.id, 1, 'agents')
  const { copy } = await copied(entry.id)
  const devices = JSON.stringify(await list({}, PAIRED))
  expect(devices).toContain('"label":"Text snippet"')
  expect(devices).not.toContain('door code is 4417')

  const operation = { projectKey: APP, operationId: nextOperation() }
  await call('inputs.delete', { ...operation, id: copy.id })
  expect(
    await call('resources.unlink', {
      ...operation,
      operationId: nextOperation(),
      id: entry.id,
      expectedRevision: 2
    })
  ).toMatchObject({ ok: true })
  expect(await list()).toMatchObject({ value: { items: [{ id: copy.id, state: 'deleted' }] } })
  const onDisk = readdirSync(host.directory)
    .map((name) => readFileSync(join(host.directory, name), 'latin1'))
    .join('')
  expect(onDisk).toContain(copy.id)
  // A random ID on disk can hold the digits alone.
  for (const part of ['Staging', 'door code is 4417', 'Priya']) {
    expect(onDisk).not.toContain(part)
  }
})

it('takes an issue from its own plugin, with the revision it had', async () => {
  const id = seed({
    kind: 'record',
    ...named('QRK-12'),
    pluginKey: 'quirky.issues',
    recordType: 'issue',
    recordId: 'QRK-12',
    recordRevision: '3'
  })
  host.requests.send.mockResolvedValueOnce({
    available: true,
    result: { state: 'found', title: 'Cache', revision: '7', text: 'Title: Cache\nStatus: open' }
  })
  const { copy } = await copied(id)
  expect(host.requests.send).toHaveBeenCalledWith({
    pluginKey: 'quirky.issues',
    projectKey: APP,
    name: 'captures.export',
    version: 1,
    input: { type: 'issue', id: 'QRK-12' }
  })
  expect(copy.revision).toBe(`record:7:${copy.digest}`)
  expect(await textOf(copy.id)).toBe('Title: Cache\nStatus: open')

  host.requests.send.mockResolvedValueOnce({ available: true, result: { state: 'missing' } })
  expect(await freeze(id)).toMatchObject({ code: 'source_missing' })
  host.requests.send.mockResolvedValueOnce({ available: false, reason: 'not_enabled' })
  expect(await freeze(id)).toMatchObject({ code: 'source_unavailable' })
})

it('copies only what agents may use, also when that changes while it is read', async () => {
  const kept = seed({ kind: 'snippet', ...named('Mine'), text: 'Mine' }, { visibility: 'people' })
  expect(await freeze(kept)).toMatchObject({ code: 'people_only' })

  const id = file(REPORT)
  const { read } = tree.snapshots
  host.snapshots.read.mockImplementationOnce(async (input) => {
    await share(id, 1, 'people')
    return read(input)
  })
  expect(await freeze(id)).toMatchObject({ code: 'people_only' })
  nothingSaved()
  await share(id, 2, 'agents')
  expect(await freeze(id, { expectedBindingRevision: 2 })).toMatchObject({
    code: 'revision_conflict',
    current: { id }
  })
  const { copy } = await copied(id)
  await share(id, 3, 'people')
  expect(await list({ resourceId: id })).toMatchObject({
    value: { items: [{ id: copy.id, state: 'withdrawn' }], usable: 0 }
  })
})

it('tells a device that a copy exists, and nothing that is in it or where it came from', async () => {
  const { copy } = await copied(file(REPORT))
  inStores(({ inputs }) => {
    const input = inputs.require(copy.id, 0)
    const use = { consumer: 'quirky.host', kind: 'loop' as const, name: 'Fix the tests' }
    inputs.recordUse(input, { ...use, placeId: 'loop-1' })
    inputs.recordUse(input, { ...use, placeId: 'loop-2' })
  })
  expect(await list()).toMatchObject({
    value: {
      items: [
        {
          workspaceName: 'app',
          usedBy: { loops: 2, runs: 0 },
          uses: [{ name: 'Fix the tests' }, {}]
        }
      ]
    }
  })
  expect(await list({}, PAIRED)).toEqual({
    ok: true,
    value: {
      items: [
        {
          label: REPORT,
          state: 'kept',
          capturedAt: expect.any(Number),
          expiresAt: expect.any(Number),
          usedBy: { loops: 2, runs: 0 }
        }
      ],
      total: 1,
      usable: 1,
      nextCursor: null
    }
  })
  const input = { projectKey: APP, id: copy.id }
  await expect(call('inputs.read', input, PAIRED)).rejects.toThrow('scope_denied')
  expect(await call('inputs.freeze', request(copy.id), PAIRED)).toMatchObject({ code: 'read_only' })
  expect(await call('inputs.read', { ...input, projectKey: NOTES })).toMatchObject({
    code: 'not_found'
  })
})

it('deletes the text of a copy and nothing else', async () => {
  const { copy } = await copied(file(REPORT))
  expect(
    await call('inputs.delete', { projectKey: APP, operationId: nextOperation(), id: copy.id })
  ).toMatchObject({
    ok: true,
    value: { status: 'deleted', copy: { state: 'deleted', digest: copy.digest } }
  })
  expect(await textOf(copy.id)).toBeNull()
  expect(tree.files.get(REPORT)).toBe(text)
})
