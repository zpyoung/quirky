import { expect, it, vi } from 'vitest'
import { provideBehavior } from './behavior-provider'
import { indexedWorkspace } from './fixtures/indexed-workspace'
import { providePinnedIndex, provideSavedIndexes } from './pinned-index-provider'
import type { IndexContext } from './refresh/index-context'
import { RefreshSessions } from './refresh/refresh-sessions'

const START = 'a'.repeat(64)
const END = 'b'.repeat(64)
const NET = "import { send } from 'net-kit'\n"
const PINS = {
  [START]: { 'src/a.ts': `${NET}export function save(user) { if (user) { send(user) } }` },
  [END]: { 'src/a.ts': `${NET}export function save(user) { if (!user) { send(user) } }` }
}

function setup(kind: 'git' | 'folder' = 'git') {
  const workspace = indexedWorkspace({ 'src/a.ts': 'export const later = 1' }, undefined, {
    kind,
    pins: PINS
  })
  const { directory, host, open } = workspace
  const context = host.context(directory, 'desktop')
  const index = (pin: string, input: Record<string, unknown> = {}, asking = context) =>
    providePinnedIndex(
      asking,
      { operationId: `build-${pin[0]}`, workspaceId: host.workspaceId, pin, ...input },
      open
    )
  const ready = async (pin: string) => {
    const result = await index(pin)
    if (result.status !== 'ready') {
      throw new Error(JSON.stringify(result))
    }
    return result.generationId
  }
  return { ...workspace, context, index, ready }
}

it.each(['git', 'folder'] as const)('compares two pinned trees of a %s workspace', async (kind) => {
  const { open, context, ready } = setup(kind)
  const before = { generationId: await ready(START) }
  const after = { generationId: await ready(END) }
  const result = await provideBehavior(context, { before, after, quotes: true }, open)
  expect(result.changes).toMatchObject([
    { kind: 'guard_inverted', capability: { path: 'src/a.ts', symbol: 'save' } }
  ])
  // Read from the pinned trees, not from the file as it is now.
  expect(result.changes[0]?.before?.citations[0]?.quote).toBe('user')
  expect(result.changes[0]?.after?.citations[0]?.quote).toBe('!user')
})

it('answers again without reading a tree that is indexed already', async () => {
  const { host, ready } = setup()
  const first = await ready(START)
  const { opened } = host.state
  host.state.pins.clear()
  expect(await ready(START)).toBe(first)
  expect(host.state.opened).toBe(opened)
})

it('builds in steps, and stops a build its caller gave up', async () => {
  const { host, directory, context } = setup()
  const workspace = indexedWorkspace({})
  const { store, observations, mappings } = await workspace.open()
  const slices = { store, observations, mappings, sessions: new RefreshSessions(store, 0) }
  const ask = (input: Record<string, unknown> = {}) =>
    providePinnedIndex(
      host.context(directory, 'desktop'),
      { operationId: 'build', workspaceId: host.workspaceId, pin: START, ...input },
      async () => slices
    )
  expect(await ask()).toEqual({ status: 'building', phase: 'capture', done: 0, total: 1 })
  expect(host.state.pinned.size).toBe(1)
  expect(await ask({ cancel: true })).toEqual({ status: 'cancelled' })
  expect(host.state.pinned.size).toBe(0)
  expect(
    await provideSavedIndexes(context, { workspaceId: host.workspaceId }, async () => slices)
  ).toEqual({ baseline: null, current: null })
})

it('keeps the latest pinned indexes and never crowds out a saved one', async () => {
  const { host, open, ready, refresh, call } = setup()
  const saved = await refresh()
  const pins = Array.from({ length: 10 }, (_, at) => String(at).repeat(64))
  const generations: string[] = []
  for (const [at, pin] of pins.entries()) {
    host.state.pins.set(pin, new Map([['src/a.ts', `export const value = ${at}`]]))
    generations.push(await ready(pin))
  }
  const { store } = await open()
  const kept = generations.filter((id) => store.generation('local', host.projectKey, id))
  expect(kept).toEqual(generations.slice(2))
  expect(store.generationsOf('local', host.projectKey).map(({ id }) => id)).toEqual([saved])
  expect(await call('index_status', { workspaceId: host.workspaceId })).toMatchObject({ ok: true })
})

it('says that a pin is gone and tells nobody else about it', async () => {
  const { host, directory, index } = setup()
  expect(await index('c'.repeat(64))).toEqual({ status: 'unavailable', reason: 'pin_unavailable' })
  await expect(index(START, { root: '/etc' })).rejects.toThrow('invalid_argument')
  await expect(index(START, { workspaceId: 'worktree:other' })).rejects.toThrow('scope_denied')
  await expect(index(START, {}, host.context(directory, 'job'))).rejects.toThrow('scope_denied')
  const stranger: IndexContext = {
    ...host.context(directory, 'paired-device'),
    invocation: { kind: 'paired-device', subject: 'phone', projectKeys: ['project:p2'] }
  }
  await expect(index(START, {}, stranger)).rejects.toThrow('scope_denied')
})

it('finds the indexes of a folder by what they were made from', async () => {
  const { host, open, context, refresh } = setup('folder')
  const asked = () => provideSavedIndexes(context, { workspaceId: host.workspaceId }, open)
  expect(await asked()).toEqual({ baseline: null, current: null })
  const baseline = await refresh({
    overlays: [{ relativePath: 'src/a.ts', version: 'v1', content: 'export const earlier = 1' }]
  })
  const current = await refresh()
  expect(await asked()).toMatchObject({
    baseline: { generationId: baseline, complete: true },
    current: { generationId: current, complete: true }
  })
})

it('offers no index that an older analyzer made', async () => {
  const { host, open, context, refresh } = setup('folder')
  await refresh()
  const { store } = await open()
  const published = store.published.bind(store)
  vi.spyOn(store, 'published').mockImplementation((key) => {
    const found = published(key)
    return found && { ...found, record: { ...found.record, extractorVersion: 1 } }
  })
  expect(await provideSavedIndexes(context, { workspaceId: host.workspaceId }, open)).toEqual({
    baseline: null,
    current: null
  })
})
