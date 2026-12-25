import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { explorerCaller } from '../fixtures/explorer-caller'
import { cyclicWorkspace, TWIN_WORKSPACE } from '../fixtures/explorer-workspace'
import { APP_WORKSPACE, PLUGIN_WORKSPACE } from '../fixtures/flow-workspace'
import { indexedWorkspace } from '../fixtures/indexed-workspace'
import { observedWorkspace } from '../fixtures/observed-workspace'
import { exportOf, recordedBy, recordedSpan } from '../fixtures/recorded-spans'
import { listProjects } from './explorer-indexes'
import { openContext } from './review-context'

const start = z.record(z.string(), z.union([z.string(), z.number()]))
const place = z.object({ path: z.string(), symbol: z.string().nullable(), surface: z.string() })
const citation = z.object({
  role: z.string(),
  path: z.string(),
  contentDigest: z.string(),
  range: z.array(z.number())
})
const capabilities = z.object({
  status: z.literal('ok'),
  items: z.array(
    z.object({
      id: z.string(),
      group: z.object({ kind: z.string(), name: z.string() }),
      transport: z.string(),
      name: z.string(),
      start,
      path: z.string(),
      answers: z.number(),
      entry: z.string(),
      usedFrom: z.array(z.string())
    })
  ),
  cursor: z.tuple([z.string(), z.number()]).nullable()
})
const handlers = z.object({
  status: z.literal('ok'),
  handlers: z.array(
    z.object({ site: place.nullable(), status: z.string(), next: start.nullable() })
  ),
  limits: z.array(z.string())
})
const steps = z.object({
  status: z.literal('ok'),
  steps: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      status: z.string(),
      site: place.nullable(),
      next: start.nullable(),
      stop: z.string().nullable(),
      citations: z.array(citation)
    })
  ),
  cursor: z.string().nullable(),
  limits: z.array(z.string())
})

async function explored(files: Record<string, string>) {
  const workspace = indexedWorkspace(files)
  const generationId = await workspace.refresh()
  const caller = explorerCaller(workspace)
  const { ask } = caller
  return {
    ...workspace,
    ...caller,
    generationId,
    list: async (query: Record<string, unknown> = {}, cursor: unknown = null) =>
      capabilities.parse(await ask('explorer.capabilities', { generationId, query, cursor })),
    handlersOf: async (from: unknown) =>
      handlers.parse(await ask('explorer.handlers', { generationId, start: from })),
    stepsOf: async (from: unknown, direction = 'used_by', cursor?: string) =>
      steps.parse(
        await ask('explorer.steps', {
          generationId,
          start: from,
          direction,
          ...(cursor ? { cursor } : {})
        })
      )
  }
}

it('leads from a channel to its handler, to who sends it and to what it calls', async () => {
  const { list, handlersOf, stepsOf } = await explored(APP_WORKSPACE)
  const { items } = await list({ text: 'plugins:list' })
  expect(items).toMatchObject([
    {
      group: { kind: 'subsystem', name: 'src/main/ipc' },
      transport: 'electron-ipc',
      name: 'plugins:list',
      answers: 1,
      entry: 'desktop-main',
      usedFrom: ['preload']
    }
  ])
  const { handlers: found } = await handlersOf(items[0]!.start)
  const next = { path: 'src/main/ipc/plugins.ts', symbol: 'registerPlugins>@handle' }
  expect(found).toMatchObject([{ status: 'resolved', next }])
  const up = await stepsOf(next)
  expect(up.steps).toContainEqual(
    expect.objectContaining({
      status: 'resolved',
      next: { path: 'src/preload/plugins-bridge.ts', symbol: 'pluginsApi.list' }
    })
  )
  const down = await stepsOf(next, 'leads_to')
  expect(down.steps.map((step) => step.next)).toEqual([
    { path: 'src/main/plugins/plugin-list.ts', symbol: 'listPlugins' }
  ])
  expect(down.limits).toEqual([])
})

it('narrows by contract, by the surface that relies on it and by where it is answered', async () => {
  const { list } = await explored(APP_WORKSPACE)
  const names = async (query: Record<string, unknown>) =>
    (await list(query)).items.map(({ transport, name }) => `${transport} ${name}`)
  const all = [
    'electron-ipc plugins:list',
    'runtime-rpc plugins.list',
    'preload-bridge api.plugins.list'
  ]
  expect(await names({})).toEqual(all)
  expect(await names({ affected: 'mobile' })).toEqual([all[1]])
  expect(await names({ affected: 'desktop-renderer' })).toEqual([all[1], all[2]])
  expect(await names({ entry: 'desktop-main' })).toEqual([all[0]])
  expect(await names({ transport: 'event' })).toEqual(['event read'])
  expect(await names({ text: 'list nothing' })).toEqual([])
})

it('groups what a manifest declares by its plugin, with who asks for it', async () => {
  const { list, handlersOf } = await explored(PLUGIN_WORKSPACE)
  const { items } = await list({ transport: 'plugin-request' })
  expect(items).toMatchObject([
    {
      group: { kind: 'plugin', name: 'lab.index' },
      name: 'record',
      start: { transport: 'plugin-request', provider: 'lab.index', name: 'record', version: 1 },
      entry: 'plugin:lab.index',
      usedFrom: ['plugin:lab.notes']
    },
    { group: { kind: 'plugin', name: 'lab.index' }, name: 'scope.start', usedFrom: [] }
  ])
  expect((await handlersOf(items[0]!.start)).handlers).toMatchObject([
    { next: { path: 'plugins/index/src/worker.ts' } }
  ])
})

it('names every handler of twins, and finds a constant by the text it holds', async () => {
  const { list, handlersOf } = await explored(TWIN_WORKSPACE)
  const [twin, ...others] = (await list({ text: 'items:save' })).items
  expect(others).toEqual([])
  expect(twin).toMatchObject({ answers: 2 })
  const { handlers: found } = await handlersOf(twin!.start)
  expect(found.map(({ status, next }) => [status, next?.path])).toEqual([
    ['ambiguous', 'src/main/ipc/notes.ts'],
    ['ambiguous', 'src/main/ipc/tasks.ts']
  ])
  expect((await list({ text: 'tasks:read' })).items).toMatchObject([
    { name: 'src/shared/channels.ts#TASKS.read', usedFrom: ['preload'] }
  ])
})

it('finds every place of a name that one file spells and another takes from a constant', async () => {
  const { list, handlersOf } = await explored({
    ...TWIN_WORKSPACE,
    'src/main/ipc/worklog.ts': `import { ipcMain } from 'electron'
export function registerWorklog() {
  ipcMain.handle('tasks:read', () => null)
}
`
  })
  // The second place answers the search too, and the first one is what gets listed.
  const { items } = await list({ text: 'worklog' })
  expect(items).toMatchObject([{ answers: 2, path: 'src/main/ipc/tasks.ts' }])
  const { handlers: found } = await handlersOf(items[0]!.start)
  expect(found.map(({ status, next }) => [status, next?.path])).toEqual([
    ['ambiguous', 'src/main/ipc/tasks.ts'],
    ['ambiguous', 'src/main/ipc/worklog.ts']
  ])
})

const RING = 450
/** Indexing the ring takes over a second on a fast machine. */
const RING_TIMEOUT_MS = 30_000

it(
  'reads only the asked page of a large cyclic system',
  async () => {
    const { list, stepsOf, open } = await explored(cyclicWorkspace(RING))
    const { store } = await open()
    const read = vi.spyOn(store, 'body')

    const names = new Set<string>()
    let cursor: [string, number] | null = null
    let pages = 0
    do {
      const page = await list({}, cursor)
      expect(page.items.length).toBeLessThanOrEqual(50)
      expect(JSON.stringify(page).length).toBeLessThan(64 * 1024)
      page.items.forEach(({ name }) => names.add(name))
      pages += 1
      ;({ cursor } = page)
    } while (cursor)
    expect({ pages, names: names.size }).toEqual({ pages: 9, names: RING })
    // The list comes from the table of contracts, so it opens no module.
    expect(read).not.toHaveBeenCalled()

    const step = { path: 'src/main/area-00/step-7.ts', symbol: 'step7' }
    const down = await stepsOf(step, 'leads_to')
    expect(down.steps.map(({ next }) => next?.symbol)).toEqual(['step8', 'hub'])
    expect(down).toMatchObject({ cursor: null, limits: [] })
    expect(read.mock.calls.length).toBeLessThan(20)

    const first = await stepsOf({ path: 'src/shared/hub.ts', symbol: 'hub' })
    expect(first.cursor).not.toBeNull()
    // No answer reads more than 200 files about one name, and it says that there were more.
    expect(first.limits).toEqual(['matches'])
    expect(JSON.stringify(first).length).toBeLessThan(64 * 1024)
    const second = await stepsOf(
      { path: 'src/shared/hub.ts', symbol: 'hub' },
      'used_by',
      first.cursor!
    )
    const seen = new Set(first.steps.map(({ id }) => id))
    expect(second.steps.length).toBeGreaterThan(0)
    expect(second.steps.filter(({ id }) => seen.has(id))).toEqual([])
  },
  RING_TIMEOUT_MS
)

it(
  'stops a question that nobody waits for, and only for whoever asked it',
  async () => {
    const workspace = indexedWorkspace(cyclicWorkspace(RING))
    const generationId = await workspace.refresh()
    const { ask } = explorerCaller(workspace)
    const paired = explorerCaller(workspace, 'paired-device')
    const target = 'question-1'
    const { store } = await workspace.open()
    const read = vi.spyOn(store, 'body')
    let answered: Promise<unknown> = Promise.resolve()
    read.mockImplementationOnce((id) => {
      // Asked while the first module is read, as a click on another item would.
      answered = paired
        .ask('explorer.cancel', { target })
        .then(async (other) => [other, await ask('explorer.cancel', { target })])
      read.mockRestore()
      return store.body(id)
    })
    const question = {
      generationId,
      requestId: target,
      start: { path: 'src/shared/hub.ts', symbol: 'hub' },
      direction: 'used_by'
    }
    const cancelled = await ask('explorer.steps', question)
    expect(await answered).toEqual([
      { status: 'ok', cancelled: false },
      { status: 'ok', cancelled: true }
    ])
    expect(cancelled).toEqual({ status: 'unavailable', reason: 'cancelled' })
    expect(await ask('explorer.steps', question)).toMatchObject({ status: 'ok' })
  },
  RING_TIMEOUT_MS
)

async function citedHandler() {
  const workspace = await explored(APP_WORKSPACE)
  const { steps: found } = await workspace.stepsOf(
    { path: 'src/main/ipc/plugins.ts', symbol: 'registerPlugins>@handle' },
    'leads_to'
  )
  const { path, contentDigest, range } = found[0]!.citations[0]!
  const source = {
    generationId: workspace.generationId,
    path,
    contentDigest,
    startLine: range[0],
    endLine: range[2]
  }
  return { ...workspace, source }
}

it('shows cited lines and opens them through references of the host', async () => {
  const { ask, citations, source } = await citedHandler()
  const shown = z
    .object({
      state: z.string(),
      excerpt: z.object({ firstLine: z.number(), lines: z.array(z.string()) }),
      open: z.string(),
      diff: z.string(),
      diffSide: z.string()
    })
    .parse(await ask('explorer.source', source))
  expect(shown).toMatchObject({ state: 'available', diffSide: 'modified' })
  expect(shown.excerpt.lines[source.startLine! - shown.excerpt.firstLine]).toContain(
    'listPlugins()'
  )
  await ask('explorer.open', { reference: shown.open })
  await ask('explorer.open', { reference: shown.diff })
  const lines = {
    workspaceId: 'worktree:w1',
    path: 'src/main/ipc/plugins.ts',
    revision: { tree: 'working' }
  }
  expect(citations.opened).toMatchObject([
    lines,
    { ...lines, diff: { side: 'modified', other: { tree: 'commit', commit: 'a'.repeat(40) } } }
  ])
})

it('shows nothing in place of source that changed, went away or was never indexed', async () => {
  const { ask, host, source, citations } = await citedHandler()
  expect(await ask('explorer.source', { ...source, contentDigest: 'f'.repeat(64) })).toEqual({
    status: 'unavailable',
    reason: 'generation_unavailable'
  })
  host.state.disk.set(source.path, 'export {}\n')
  expect(await ask('explorer.source', source)).toEqual({
    status: 'ok',
    state: 'changed',
    reason: null
  })
  host.state.disk.delete(source.path)
  expect(await ask('explorer.source', source)).toMatchObject({ state: 'missing' })
  expect(citations.cited).toEqual([])
})

it('says that a remote checkout cannot be opened, and still shows its lines', async () => {
  const { ask, source, citations } = await citedHandler()
  citations.check = { state: 'unsupported', reason: 'remote' }
  expect(await ask('explorer.source', source)).toMatchObject({
    state: 'unsupported',
    reason: 'remote',
    excerpt: { lines: expect.arrayContaining([expect.stringContaining('ipcMain')]) },
    open: null,
    diff: null
  })
})

it('lets a paired device read the cited lines, and gives it nothing to open', async () => {
  const workspace = await citedHandler()
  const paired = explorerCaller(workspace, 'paired-device')
  expect(await paired.ask('explorer.source', workspace.source)).toEqual({
    status: 'ok',
    state: 'available',
    reason: 'paired',
    excerpt: {
      firstLine: expect.any(Number),
      lines: expect.arrayContaining([expect.stringContaining('listPlugins()')])
    }
  })
  expect(paired.citations.cited).toEqual([])
  workspace.host.state.disk.set(workspace.source.path, 'export {}\n')
  expect(await paired.ask('explorer.source', workspace.source)).toEqual({
    status: 'ok',
    state: 'changed',
    reason: null
  })
  expect(
    await paired.ask('explorer.capabilities', {
      generationId: workspace.generationId,
      query: { text: 'plugins:list' }
    })
  ).toMatchObject({ status: 'ok', items: [{ name: 'plugins:list' }] })
})

it('lists, checks and rebuilds the indexes of one project', async () => {
  const { ask, host, generationId } = await explored(APP_WORKSPACE)
  expect(await ask('explorer.indexes')).toMatchObject({
    workspaces: ['worktree:w1'],
    indexes: [{ generationId, workspaceId: 'worktree:w1', tree: 'working', complete: true }]
  })
  expect(await ask('explorer.check', { generationId })).toEqual({ status: 'current' })
  host.state.disk.set('src/shared/new.ts', 'export const added = 1\n')
  expect(await ask('explorer.check', { generationId })).toEqual({ status: 'outdated' })
  const view = { operationId: 'refresh-1', workspaceId: 'worktree:w1', tree: 'working' }
  const { index } = z
    .object({ status: z.literal('ready'), index: z.object({ generationId: z.string() }) })
    .parse(await ask('explorer.refresh', view))
  expect(index.generationId).not.toBe(generationId)
  // The panel still shows the old index, which is gone now.
  expect(await ask('explorer.capabilities', { generationId, query: {} })).toEqual({
    status: 'unavailable',
    reason: 'generation_unavailable'
  })
})

it('checks a base index against the base it was asked for, not where HEAD left it', async () => {
  const { ask, host, refresh } = await explored(APP_WORKSPACE)
  const generationId = await refresh({ tree: 'base', base: 'b'.repeat(40) })
  expect(await ask('explorer.check', { generationId })).toEqual({ status: 'current' })
  host.state.disk.set('src/shared/new.ts', 'export const added = 1\n')
  expect(await ask('explorer.check', { generationId })).toEqual({ status: 'outdated' })
})

it('opens a review by ID, and forgets it with the grant', async () => {
  const { ask, context, host, open, generationId } = await explored(APP_WORKSPACE)
  const starts = [{ transport: 'electron-ipc', name: 'plugins:list' }]
  const review = {
    kind: 'review',
    subject: 'review-7',
    index: { workspaceId: 'worktree:w1' },
    starts
  }
  const { resourceId } = await openContext(context(), review, open)
  const contextId = resourceId.replace('context:', '')
  expect(await ask('explorer.context', { contextId })).toMatchObject({
    status: 'ok',
    kind: 'review',
    workspaceId: 'worktree:w1',
    index: { generationId },
    starts
  })
  await expect(
    openContext(context(), { ...review, index: { workspaceId: 'worktree:w2' } }, open)
  ).rejects.toThrow('scope_denied')
  const baseless = { workspaceId: 'worktree:w1', tree: 'base' }
  for (const invalid of [{ note: 'x' }, { index: baseless }]) {
    await expect(openContext(context(), { ...review, ...invalid }, open)).rejects.toThrow(
      'invalid_argument'
    )
  }
  const job = { ...context(), invocation: { ...context().invocation!, kind: 'job' as const } }
  await expect(openContext(job, review, open)).rejects.toThrow('scope_denied')
  host.state.granted = false
  await expect(openContext(context(), review, open)).rejects.toThrow('scope_denied')
  await expect(ask('explorer.context', { contextId })).rejects.toThrow('scope_denied')
  host.state.granted = true
  expect(await ask('explorer.context', { contextId })).toEqual({
    status: 'unavailable',
    reason: 'context_unavailable'
  })
})

it('forgets a review with its workspace, also when its index was replaced before', async () => {
  const { ask, context, host, open, refresh, generationId } = await explored(APP_WORKSPACE)
  const review = { kind: 'range', subject: 'range-1', index: { generationId } }
  const { resourceId } = await openContext(context(), review, open)
  const contextId = resourceId.replace('context:', '')
  host.state.disk.set('src/shared/new.ts', 'export const added = 1\n')
  await refresh()
  await openContext(context(), review, open)
  const shown = () => ask('explorer.context', { contextId })
  expect(await shown()).toMatchObject({ status: 'ok', index: null })
  const catalog = await context().projects.catalog()
  const removed = { catalog: async () => ({ ...catalog, worktrees: [] }) }
  await ask('explorer.indexes', {}, { ...context(), projects: removed })
  expect(await shown()).toEqual({ status: 'unavailable', reason: 'context_unavailable' })
})

it('removes the recorded spans of a grant that ended, also when only the panel asks', async () => {
  const workspace = observedWorkspace()
  const { approve, call, host } = workspace
  const text = exportOf(recordedBy([recordedSpan(1)]))
  await call('import_observations', { approvalId: await approve(), export: { text } })
  host.state.granted = false
  await expect(explorerCaller(workspace).ask('explorer.indexes')).rejects.toThrow('scope_denied')
  host.state.granted = true
  expect(await call('observation_status', {})).toMatchObject({ approvals: [] })
})

it('answers nobody but a window or a device with a grant for that one project', async () => {
  const workspace = indexedWorkspace(APP_WORKSPACE)
  const generationId = await workspace.refresh()
  const input = { generationId, query: {} }
  const plugin = explorerCaller(workspace, 'plugin')
  await expect(plugin.ask('explorer.capabilities', input)).rejects.toThrow('scope_denied')
  await expect(listProjects(plugin.context())).rejects.toThrow('scope_denied')
  const { ask, context } = explorerCaller(workspace)
  await expect(
    ask('explorer.capabilities', { ...input, projectKey: 'project:p2' })
  ).rejects.toThrow('scope_denied')
  expect(await listProjects(context())).toEqual({
    projects: [{ key: 'project:p1', label: 'Test' }]
  })
  workspace.host.state.granted = false
  await expect(ask('explorer.steps', { generationId })).resolves.toMatchObject({
    reason: 'invalid_argument'
  })
  await expect(ask('explorer.capabilities', input)).rejects.toThrow('scope_denied')
  expect(await listProjects(context())).toEqual({ projects: [] })
})
