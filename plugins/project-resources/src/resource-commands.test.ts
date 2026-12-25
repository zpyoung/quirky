import type { Invocation } from '@quirky/plugin-sdk'
import { expect, it, vi } from 'vitest'
import { listApprovedProjects } from './approved-projects'
import {
  APP,
  DESKTOP,
  entryOf,
  nextOperation,
  NOTES,
  PAGE,
  PAIRED,
  TWIN,
  prepareResourceCommands
} from './fixtures/command-caller'
import fixtures from './fixtures/resource-entries-v5.json'
import { resourceEntrySchema } from './resource-entry'

const { host, context, call, save, list } = prepareResourceCommands()

it.each(fixtures)('stores and reads back the v5 entry for $target', async ({ target, entry }) => {
  vi.useFakeTimers({ toFake: ['Date'], now: entry.createdAt })
  const reply = await call('resources.save', {
    projectKey: entry.scope.projectKey,
    operationId: nextOperation(),
    target
  })
  const saved = entryOf(reply).entry
  expect({ ...saved, id: entry.id }).toEqual(resourceEntrySchema.parse(entry))
  expect((await list(APP)).items).toEqual([saved])
})

it('lists a source once per scope however often it is saved', async () => {
  for (const key of [APP, NOTES]) {
    const first = await save(key, PAGE, 'Guide')
    const again = await save(key, `${PAGE}#`, 'Another name')
    expect(first.status).toBe('saved')
    expect(again).toEqual({ status: 'exists', entry: first.entry })
    expect((await list(key)).items).toEqual([first.entry])
  }
  const ids = [await list(APP), await list(NOTES)].map(({ items }) => items[0]?.id)
  expect(new Set(ids).size).toBe(2)
})

it('keeps two sources that share a name', async () => {
  await save(APP, `${PAGE}/one`, 'Guide')
  await save(APP, `${PAGE}/two`, 'Guide')
  expect((await list(APP)).items.map(({ user }) => user.label)).toEqual(['Guide', 'Guide'])
})

it('reports the current revision for a stale write and keeps the newer edit', async () => {
  const { entry } = await save(APP, PAGE)
  const edit = { projectKey: APP, id: entry.id, expectedRevision: 1 }
  const renamed = entryOf(
    await call('resources.rename', { ...edit, operationId: nextOperation(), label: 'First' })
  ).entry
  expect(renamed).toMatchObject({ revision: 2, user: { label: 'First' }, source: entry.source })
  const conflict = { ok: false, code: 'revision_conflict', current: renamed }
  expect(
    await call('resources.rename', { ...edit, operationId: nextOperation(), label: 'Second' })
  ).toMatchObject(conflict)
  expect(await call('resources.unlink', { ...edit, operationId: nextOperation() })).toMatchObject(
    conflict
  )
  expect((await list(APP)).items).toEqual([renamed])
})

it('repeats the first result for a retry and never restores a removed resource', async () => {
  const request = {
    projectKey: APP,
    operationId: nextOperation(),
    target: { kind: 'url', url: PAGE },
    label: null
  }
  const { entry } = entryOf(await call('resources.save', request))
  expect(entryOf(await call('resources.save', request))).toEqual({
    status: 'saved',
    entry
  })
  expect(await call('resources.save', { ...request, label: 'Changed' })).toMatchObject({
    code: 'operation_reused'
  })
  const removal = {
    projectKey: APP,
    operationId: nextOperation(),
    id: entry.id,
    expectedRevision: 1
  }
  const removed = { ok: true, value: { status: 'unlinked', id: entry.id } }
  expect(await call('resources.unlink', removal)).toEqual(removed)
  expect(await call('resources.unlink', removal)).toEqual(removed)
  expect(await call('resources.save', request)).toMatchObject({ code: 'already_removed' })
  expect((await list(APP)).items).toEqual([])
  expect((await save(APP, PAGE)).status).toBe('saved')
})

it('repeats a save whose workspace was deleted before the reply arrived', async () => {
  const request = {
    projectKey: APP,
    operationId: nextOperation(),
    target: {
      kind: 'workspace-path',
      workspaceKey: 'worktree:repo-app::/work/app',
      path: 'plan.md'
    }
  }
  const first = await call('resources.save', request)
  expect(first).toMatchObject({ ok: true, value: { status: 'saved' } })
  host.worktrees = []
  expect(await call('resources.save', request)).toEqual(first)
  expect(await call('resources.save', { ...request, operationId: nextOperation() })).toMatchObject({
    code: 'unknown_workspace'
  })
})

it('gives no hint that a resource exists in another project', async () => {
  const secret = await save(TWIN, PAGE, 'Unannounced')
  expect((await save(APP, PAGE)).status).toBe('saved')
  const probe = (id: string) =>
    call('resources.unlink', {
      projectKey: APP,
      operationId: nextOperation(),
      id,
      expectedRevision: 1
    })
  const elsewhere = await probe(secret.entry.id)
  expect(elsewhere).toEqual(await probe('res_00000000-0000-4000-8000-000000000000'))
  expect(elsewhere).toMatchObject({ code: 'not_found' })
  expect(JSON.stringify(await list(APP))).not.toContain('Unannounced')
})

it('stops at once when a grant is removed and keeps the data for when it returns', async () => {
  const { entry } = await save(NOTES, PAGE)
  host.approved = [APP]
  await expect(list(NOTES)).rejects.toThrow(/^scope_denied$/)
  await expect(save(NOTES, PAGE)).rejects.toThrow(/^scope_denied$/)
  expect((await listApprovedProjects(context())).projects.map(({ key }) => key)).toEqual([APP])
  host.approved = [NOTES]
  expect((await list(NOTES)).items).toEqual([entry])
})

it('still lists a removed folder by its key, but only to callers who can use it', async () => {
  const removed = 'folder:removed'
  host.approved = [APP, removed, 'project:removed']
  const caller: Invocation = { ...DESKTOP, projectKeys: [APP, removed] }
  expect((await listApprovedProjects(context(caller))).projects).toEqual([
    { key: APP, label: 'App', group: 'Client', kind: 'project' },
    { key: removed, label: removed, group: null, kind: 'folder' }
  ])
})

it('checks the caller on every command', async () => {
  const requests: [string, object][] = [
    ['resources.list', {}],
    ['resources.save', { operationId: 'operation-x', target: { kind: 'url', url: PAGE } }],
    ['resources.rename', { operationId: 'operation-x', id: 'a', expectedRevision: 1, label: 'a' }],
    ['resources.unlink', { operationId: 'operation-x', id: 'a', expectedRevision: 1 }],
    ['files.pick', { operationId: 'operation-x', item: 'file' }],
    ['files.describe', { workspaceKey: 'worktree:repo-app::/work/app', path: 'a' }],
    ['resources.check', { ids: ['a'] }],
    ['resources.refresh', {}],
    ['resources.bindings', { id: 'a' }],
    ['resources.open', { id: 'a' }],
    ['collections.list', {}],
    ['collections.read', { id: 'a' }],
    ['collections.create', { operationId: 'operation-x', name: 'a' }],
    ['memberships.remove', { operationId: 'operation-x', id: 'a', expectedRevision: 1 }]
  ]
  const callers: Invocation[] = [
    { ...DESKTOP, projectKeys: [TWIN] },
    { ...DESKTOP, kind: 'plugin' },
    { ...DESKTOP, kind: 'avatar' }
  ]
  for (const [command, input] of requests) {
    for (const caller of callers) {
      await expect(call(command, { projectKey: APP, ...input }, caller)).rejects.toThrow(
        /^scope_denied$/
      )
    }
  }
})

it('lets a paired device read its projects without host paths and change nothing', async () => {
  const workspaceKey = 'worktree:repo-app::/work/app'
  const target = { kind: 'workspace-path', workspaceKey, path: 'plan.md' }
  await call('resources.save', { projectKey: APP, operationId: nextOperation(), target })
  const page = await list(APP, {}, PAIRED)
  expect(page.items[0].source).toMatchObject({ kind: 'workspace-path', path: 'plan.md' })
  expect(JSON.stringify(page)).not.toContain('/work/app')
  const edit = { projectKey: APP, id: page.items[0].id, expectedRevision: 1 }
  for (const [command, input] of [
    ['resources.save', { projectKey: APP, target }],
    ['resources.rename', { ...edit, label: 'Phone' }],
    ['resources.unlink', edit]
  ] as const) {
    expect(await call(command, { ...input, operationId: nextOperation() }, PAIRED)).toMatchObject({
      ok: false,
      code: 'read_only'
    })
  }
  expect((await list(APP)).items[0].user.label).toBeNull()
  expect(await listApprovedProjects(context(PAIRED))).toEqual({
    canEdit: false,
    projects: [{ key: APP, label: 'App', group: 'Client', kind: 'project' }]
  })
})

it('pages through every resource once while others are added and removed', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1790000000000 })
  const saved = []
  for (let index = 0; index < 5; index += 1) {
    vi.setSystemTime(1790000000000 + Math.floor(index / 2))
    saved.push((await save(APP, `${PAGE}/${index}`)).entry)
  }
  const first = await list(APP, { limit: 2 })
  vi.setSystemTime(1790000001000)
  await save(APP, `${PAGE}/later`)
  await call('resources.unlink', {
    projectKey: APP,
    operationId: nextOperation(),
    id: first.items[1].id,
    expectedRevision: 1
  })
  const second = await list(APP, { limit: 2, cursor: first.nextCursor })
  const third = await list(APP, { limit: 2, cursor: second.nextCursor })
  expect(third.nextCursor).toBeNull()
  const seen = [first, second, third].flatMap(({ items }) => items.map(({ id }) => id))
  expect([...seen].sort()).toEqual(saved.map(({ id }) => id).sort())
  expect(await call('resources.list', { projectKey: APP, cursor: 'WzEsMl0' })).toMatchObject({
    code: 'invalid_cursor'
  })
})

it('refuses invalid input without repeating it', async () => {
  const refused = [
    { projectKey: APP, limit: 0 },
    { projectKey: APP, surprise: 'private-value' }
  ]
  for (const input of refused) {
    const reply = await call('resources.list', input)
    expect(reply).toMatchObject({ ok: false, code: 'invalid_argument' })
    expect(JSON.stringify(reply)).not.toContain('private-value')
  }
  expect(
    await call('resources.save', {
      projectKey: APP,
      operationId: nextOperation(),
      target: { kind: 'url', url: PAGE },
      label: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
    })
  ).toMatchObject({ code: 'credentials_refused' })
  expect((await list(APP)).items).toEqual([])
})
