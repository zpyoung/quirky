import type { FileReferenceInspection } from '@quirky/plugin-sdk'
import { expect, it } from 'vitest'
import { z } from 'zod'
import {
  APP,
  entryOf,
  nextOperation,
  PAGE,
  PAIRED,
  prepareResourceCommands
} from './fixtures/command-caller'

const { host, call, save, list } = prepareResourceCommands()

const MAIN = 'worktree:repo-app::/work/app'
const digest = 'a'.repeat(64)
const later = 'b'.repeat(64)
const lines = { start: 3, end: 6, digest }
const exact = { kind: 'workspace-path', workspaceKey: MAIN, path: 'src/app.ts', item: 'file' }
const anywhere = { kind: 'project-path', path: 'src/app.ts', item: 'file' }
const external = { kind: 'external-item', handle: 'c2VhbGVk', name: 'brief.pdf', item: 'file' }

function answer(...results: FileReferenceInspection[]) {
  host.files.inspect.mockResolvedValueOnce({ results })
}
const request = (target: object) => ({ projectKey: APP, operationId: nextOperation(), target })
const saveFile = async (target: object) =>
  entryOf(await call('resources.save', request(target))).entry
const checkedSchema = z.object({ value: z.object({ states: z.array(z.unknown()) }) })
const check = (...ids: string[]) => call('resources.check', { projectKey: APP, ids })

it('turns what the host picked into something to save, without its place on disk', async () => {
  const pick = { projectKey: APP, operationId: nextOperation(), item: 'file' }
  host.files.pick
    .mockResolvedValueOnce({ status: 'choosing' })
    .mockResolvedValueOnce({
      status: 'picked',
      item: 'file',
      name: 'app',
      place: { kind: 'workspace', workspaceId: MAIN, path: 'src/app.ts' }
    })
    .mockResolvedValueOnce({
      status: 'picked',
      item: 'file',
      name: 'brief.pdf',
      place: { kind: 'external', handle: 'c2VhbGVk' }
    })
  expect(await call('files.pick', pick)).toEqual({ ok: true, value: { status: 'choosing' } })
  expect(await call('files.pick', pick)).toEqual({
    ok: true,
    value: { status: 'picked', target: exact, checkout: 'app' }
  })
  expect(await call('files.pick', pick)).toEqual({
    ok: true,
    value: { status: 'picked', target: external, checkout: null }
  })
  expect(host.files.pick.mock.calls).toEqual(Array(3).fill([pick]))
})

it('describes an editor selection with the digest that saving it needs', async () => {
  const selection = { projectKey: APP, workspaceKey: MAIN, path: 'src/app.ts' }
  answer({
    state: 'available',
    item: 'file',
    lines,
    workspaces: [{ workspaceId: MAIN, name: 'app' }]
  })
  expect(await call('files.describe', { ...selection, lines: { start: 3, end: 6 } })).toEqual({
    ok: true,
    value: { target: { ...exact, lines }, checkout: 'app' }
  })
  expect(host.files.inspect).toHaveBeenLastCalledWith({
    projectKey: APP,
    references: [
      {
        place: { kind: 'workspace', workspaceId: MAIN, path: 'src/app.ts' },
        item: 'file',
        lines: { start: 3, end: 6 }
      }
    ]
  })
  answer({ state: 'missing' })
  expect(await call('files.describe', selection)).toMatchObject({ code: 'file_unavailable' })
  answer({ state: 'unsupported', reason: 'too_large' })
  expect(await call('files.describe', { ...selection, lines: { start: 3, end: 6 } })).toMatchObject(
    { code: 'lines_too_large' }
  )
  answer({ state: 'unsupported', reason: 'secret' })
  expect(await call('files.describe', { ...selection, lines: { start: 3, end: 6 } })).toMatchObject(
    { code: 'lines_secret' }
  )
  host.files.inspect.mockClear()
  expect(await call('files.describe', { ...selection, path: '../x' })).toMatchObject({
    code: 'invalid_path'
  })
  expect(host.files.inspect).not.toHaveBeenCalled()
})

it('saves a chosen file only while it is there, and repeats the first answer afterwards', async () => {
  const wanted = request({ ...exact, lines })
  answer({ state: 'changed', reason: 'lines', item: 'file' })
  expect(await call('resources.save', wanted)).toMatchObject({ code: 'lines_changed' })
  answer({ state: 'missing' })
  expect(await call('resources.save', wanted)).toMatchObject({ code: 'file_unavailable' })
  expect((await list(APP)).items).toEqual([])

  answer({ state: 'available' })
  const saved = await call('resources.save', wanted)
  expect(entryOf(saved).entry.source).toMatchObject({ name: 'src/app.ts:3-6', lines })
  answer({ state: 'missing' })
  expect(await call('resources.save', wanted)).toEqual(saved)
})

it('refuses lines of a folder or of something outside the project', async () => {
  for (const target of [
    { ...exact, item: 'folder', lines },
    { ...external, lines },
    { kind: 'project-path', path: 'src/app.ts', lines }
  ]) {
    expect(await call('resources.save', request(target))).toMatchObject({
      code: 'invalid_argument'
    })
  }
})

it('says what happened to each file and how to fix it', async () => {
  const ranged = await saveFile({ ...exact, lines })
  const pathOnly = await saveFile({ kind: 'workspace-path', workspaceKey: MAIN, path: 'gone.md' })
  const shared = await saveFile(anywhere)
  const outside = await saveFile(external)
  const link = (await save(APP, PAGE)).entry
  const twin = { workspaceId: 'worktree:twin', name: 'twin' }
  answer(
    { state: 'changed', reason: 'lines', lines: { ...lines, digest: later } },
    { state: 'missing', reason: 'workspace' },
    { state: 'ambiguous', workspaces: [{ workspaceId: MAIN, name: 'app' }, twin] },
    { state: 'offline' }
  )
  answer({ state: 'available', workspaces: [twin] })
  const ids = [ranged, pathOnly, shared, outside, link].map(({ id }) => id)
  const reply = checkedSchema.parse(await check(...ids, 'res_unknown'))
  expect(reply.value.states).toMatchObject([
    {
      id: ranged.id,
      health: { state: 'changed', reason: 'lines', coverage: 'revision', observedRevision: later },
      checked: true,
      repairs: ['accept']
    },
    {
      id: pathOnly.id,
      health: { state: 'missing', reason: 'workspace' },
      repairs: ['any_checkout', 'choose']
    },
    {
      id: shared.id,
      health: { state: 'ambiguous' },
      repairs: [],
      checkouts: [
        { workspaceKey: MAIN, name: 'app' },
        { workspaceKey: 'worktree:twin', name: 'twin' }
      ]
    },
    { id: outside.id, health: { state: 'offline' }, checked: false, repairs: ['retry'] },
    // A link would have to be fetched, so nobody claims to know.
    { id: link.id, health: { state: 'unknown', reason: 'not_checkable', checkedAt: null } }
  ])
  // The other checkouts are only asked about the exact path that is gone.
  expect(host.files.inspect).toHaveBeenLastCalledWith({
    projectKey: APP,
    references: [{ place: { kind: 'project', path: 'gone.md' } }]
  })

  answer({ state: 'missing' })
  answer({ state: 'missing' })
  expect(await check(pathOnly.id)).toMatchObject({ value: { states: [{ repairs: ['choose'] }] } })
})

it('opens the saved place, or the checkout the user chose for a project path', async () => {
  const shared = await saveFile({ ...anywhere, lines })
  host.files.open.mockResolvedValue({ opened: true, result: { state: 'available' } })
  const open = { projectKey: APP, id: shared.id }
  expect(await call('resources.open', open)).toEqual({
    ok: true,
    value: { opened: true, state: 'current', reason: null }
  })
  await call('resources.open', { ...open, workspaceKey: MAIN })
  expect(host.files.open.mock.calls.map(([{ reference }]) => reference)).toEqual([
    { place: { kind: 'project', path: 'src/app.ts' }, item: 'file', lines },
    { place: { kind: 'workspace', workspaceId: MAIN, path: 'src/app.ts' }, item: 'file', lines }
  ])
  const link = (await save(APP, PAGE)).entry
  expect(await call('resources.open', { ...open, id: link.id })).toMatchObject({
    code: 'invalid_argument'
  })
  expect(await call('resources.open', { ...open, id: 'res_unknown' })).toMatchObject({
    code: 'not_found'
  })
})

it('repairs a reference in place and never onto another saved one', async () => {
  const { id } = await saveFile({ ...exact, lines })
  const label = await call('resources.rename', {
    projectKey: APP,
    operationId: nextOperation(),
    id,
    expectedRevision: 1,
    label: 'Entry point'
  })
  expect(label).toMatchObject({ ok: true })
  const relink = (expectedRevision: number, target: object, entryId = id) =>
    call('resources.relink', { ...request(target), id: entryId, expectedRevision })

  expect(await relink(1, anywhere)).toMatchObject({ code: 'revision_conflict' })
  answer({ state: 'missing' })
  expect(await relink(2, anywhere)).toMatchObject({ code: 'file_unavailable' })
  const current = { ...lines, digest: later }
  expect(await relink(2, { ...exact, lines: current })).toMatchObject({
    ok: true,
    value: {
      status: 'relinked',
      entry: { id, revision: 3, user: { label: 'Entry point' }, source: { lines: current } }
    }
  })

  const shared = await saveFile(anywhere)
  expect(await relink(3, anywhere)).toMatchObject({ code: 'already_saved' })
  const link = (await save(APP, PAGE)).entry
  expect(await relink(1, { kind: 'current', observed: null }, link.id)).toMatchObject({
    code: 'invalid_argument'
  })
  expect(await relink(1, exact, link.id)).toMatchObject({ code: 'invalid_argument' })
  expect((await list(APP)).items.map((entry) => entry.source)).toEqual(
    expect.arrayContaining([
      shared.source,
      link.source,
      expect.objectContaining({ kind: 'workspace-path', lines: current })
    ])
  )
})

it('tells a paired device whether files are there and nothing it could act on', async () => {
  const outside = await saveFile(external)
  const shared = await saveFile(anywhere)
  const page = JSON.stringify(await list(APP, {}, PAIRED))
  expect(page).toContain('brief.pdf')
  expect(page).not.toContain(external.handle)

  answer(
    { state: 'missing' },
    { state: 'ambiguous', workspaces: [{ workspaceId: MAIN, name: 'app' }] }
  )
  const ids = [outside.id, shared.id]
  expect(await call('resources.check', { projectKey: APP, ids }, PAIRED)).toEqual({
    ok: true,
    value: {
      states: [
        {
          id: outside.id,
          state: 'missing',
          reason: null,
          checkedAt: expect.any(Number),
          checked: true
        },
        {
          id: shared.id,
          state: 'current',
          reason: null,
          checkedAt: expect.any(Number),
          checked: true
        }
      ]
    }
  })
  for (const [command, input] of [
    ['files.pick', { operationId: nextOperation(), item: 'file' }],
    ['files.describe', { workspaceKey: MAIN, path: 'src/app.ts' }],
    ['resources.open', { id: shared.id }],
    ['resources.relink', { ...request(exact), id: shared.id, expectedRevision: 1 }]
  ] as const) {
    expect(await call(command, { projectKey: APP, ...input }, PAIRED)).toMatchObject({
      code: 'read_only'
    })
  }
  expect(host.files.pick).not.toHaveBeenCalled()
  expect(host.files.open).not.toHaveBeenCalled()
})

it('gives a paired device no digest of a file, now or from an earlier place', async () => {
  answer({ state: 'available', lines })
  const { id } = await saveFile({ ...exact, lines })
  answer({ state: 'available', lines: { ...lines, digest: later } })
  expect(
    await call('resources.relink', {
      ...request({ ...exact, lines: { ...lines, digest: later } }),
      id,
      expectedRevision: 1
    })
  ).toMatchObject({ value: { entry: { binding: { revision: 2, sourceRevision: later } } } })

  const read = { projectKey: APP, id }
  expect(JSON.stringify(await call('resources.bindings', read))).toContain(digest)
  const answers = [
    await call('resources.bindings', read, PAIRED),
    await call('resources.list', { projectKey: APP, only: id }, PAIRED)
  ]
  expect(answers).toMatchObject([
    { value: { replaced: [{ source: { lines: { start: 3, end: 6 } }, sourceRevision: null }] } },
    { value: { items: [{ source: { lines: { start: 3, end: 6 } } }] } }
  ])
  expect(JSON.stringify(answers)).not.toMatch(new RegExp(`${digest}|${later}`))
})

it('returns nothing about a file once the host refuses the project', async () => {
  const { id } = await saveFile(exact)
  host.files.inspect.mockRejectedValue(new Error('scope_denied'))
  await expect(check(id)).rejects.toThrow(/^scope_denied$/)
})
