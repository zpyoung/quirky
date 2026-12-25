import { expect, it } from 'vitest'
import { z } from 'zod'
import { APP_WORKSPACE, PLUGIN_WORKSPACE } from '../fixtures/flow-workspace'
import { indexedWorkspace } from '../fixtures/indexed-workspace'
import type { FlowBudgetOptions } from './flow-budget'
import { flowResult, type FlowResult, type FlowSite, type FlowStep } from './flow-contract'

const answered = z.object({ ok: z.literal(true), value: flowResult })

async function indexed(files: Record<string, string>, budget?: FlowBudgetOptions) {
  const workspace = indexedWorkspace(files, budget)
  await workspace.refresh()
  const index = { workspaceId: workspace.host.workspaceId }
  const ask =
    (name: string) =>
    async (start: Record<string, unknown>, options: Record<string, unknown> = {}) =>
      answered.parse(await workspace.call(name, { index, start, ...options })).value
  return { ...workspace, index, trace: ask('trace_flow'), impact: ask('change_impact') }
}

function named(site: FlowSite | null): string | null {
  return site && `${site.path}#${site.symbol ?? ''}`
}

function going(direction: FlowStep['direction'], { steps }: FlowResult) {
  return steps
    .filter((step) => step.direction === direction)
    .map(({ from, to, kind, status, stop }) => ({
      at: named(direction === 'upstream' ? from : to),
      kind,
      status,
      ...(stop ? { stop } : {})
    }))
}

it('follows a window through the preload bridge to the handler main registered', async () => {
  const { trace } = await indexed(APP_WORKSPACE)
  const result = await trace({ transport: 'preload-bridge', name: 'api.plugins.list' })
  expect(result.status).toBe('ok')
  expect(going('start', result)).toEqual([
    { at: 'src/preload/plugins-bridge.ts#pluginsApi.list', kind: 'entry', status: 'resolved' }
  ])
  expect(going('upstream', result)).toEqual([
    { at: 'src/renderer/plugin-list.ts#showPlugins', kind: 'may_dispatch', status: 'resolved' }
  ])
  expect(going('downstream', result)).toEqual([
    {
      at: 'src/main/ipc/plugins.ts#registerPlugins>@handle',
      kind: 'may_dispatch',
      status: 'resolved'
    },
    { at: 'src/main/plugins/plugin-list.ts#listPlugins', kind: 'call', status: 'resolved' },
    { at: 'src/main/plugins/changes.ts#@on', kind: 'may_dispatch', status: 'resolved' },
    { at: 'src/main/plugins/changes.ts#remember', kind: 'may_dispatch', status: 'resolved' },
    { at: 'src/main/plugins/changes.ts#audit', kind: 'call', status: 'resolved' },
    { at: 'src/main/plugins/changes.ts#again', kind: 'call', status: 'resolved' },
    { at: 'src/main/plugins/changes.ts#remember', kind: 'call', status: 'resolved', stop: 'cycle' }
  ])
  const crossing = result.steps.find(({ via }) => via?.transport === 'electron-ipc')!
  expect(crossing).toMatchObject({
    resolver: 'electron-ipc@1',
    via: { name: 'plugins:list' },
    citations: [
      { role: 'site', path: 'src/preload/plugins-bridge.ts', range: [4, 33, 4, 67] },
      { role: 'registration', path: 'src/main/ipc/plugins.ts' },
      { role: 'target', path: 'src/main/ipc/plugins.ts' }
    ]
  })
  const caller = result.steps.find(({ direction }) => direction === 'upstream')!
  expect(caller.branches).toEqual([
    { kind: 'true', range: [4, 6, 4, 19], predicate: expect.any(String) }
  ])
  expect(result.evidence).toEqual({
    declared: 'not_applicable',
    registered: 'yes',
    callers: 'production'
  })
})

it('finds every surface that depends on an exported function', async () => {
  const { impact } = await indexed(APP_WORKSPACE)
  const result = await impact({ path: 'src/main/plugins/plugin-list.ts', symbol: 'listPlugins' })
  expect(going('upstream', result)).toEqual([
    { at: 'src/main/ipc/plugins.ts#registerPlugins>@handle', kind: 'call', status: 'resolved' },
    {
      at: 'src/main/plugins/plugin-list.test.ts#@it',
      kind: 'call',
      status: 'resolved',
      stop: 'test'
    },
    {
      at: 'src/main/runtime/rpc/plugins.ts#@defineMethod.handler',
      kind: 'call',
      status: 'resolved'
    },
    {
      at: 'src/preload/plugins-bridge.ts#pluginsApi.list',
      kind: 'may_dispatch',
      status: 'resolved'
    },
    { at: 'mobile/src/plugins.ts#loadPlugins', kind: 'may_dispatch', status: 'candidate' },
    { at: 'src/renderer/plugin-list.ts#showPlugins', kind: 'may_dispatch', status: 'resolved' },
    {
      at: 'src/renderer/plugin-list.ts#showPlugins',
      kind: 'may_dispatch',
      status: 'resolved',
      stop: 'seen'
    }
  ])
  expect(result.surfaces).toEqual([
    { surface: 'desktop-main', production: 1, tests: 1 },
    { surface: 'desktop-renderer', production: 1, tests: 0 },
    { surface: 'mobile', production: 1, tests: 0 },
    { surface: 'preload', production: 1, tests: 0 },
    { surface: 'runtime', production: 1, tests: 0 }
  ])
})

it('follows a runtime method to its handler and to the clients that ask for it', async () => {
  const { trace } = await indexed(APP_WORKSPACE)
  const result = await trace({ transport: 'runtime-rpc', name: 'plugins.list' })
  expect(going('start', result)).toEqual([
    {
      at: 'src/main/runtime/rpc/plugins.ts#@defineMethod.handler',
      kind: 'entry',
      status: 'resolved'
    }
  ])
  expect(going('upstream', result).map(({ at }) => at)).toEqual([
    'mobile/src/plugins.ts#loadPlugins',
    'src/renderer/plugin-list.ts#showPlugins'
  ])
  expect(going('downstream', result)[0]).toMatchObject({
    at: 'src/main/plugins/plugin-list.ts#listPlugins'
  })
})

const RECORD = { transport: 'plugin-request', provider: 'lab.index', name: 'record' }
const START = { transport: 'plugin-request', provider: 'lab.index', name: 'scope.start' }

it('follows a declared consumer to the provider that declared and registered the operation', async () => {
  const { trace } = await indexed(PLUGIN_WORKSPACE)
  const result = await trace({ path: 'plugins/notes/src/save.ts', symbol: 'save' })
  const crossing = result.steps.find(({ via }) => via?.transport === 'plugin-request')!
  expect(crossing).toMatchObject({
    status: 'resolved',
    via: { provider: 'lab.index', name: 'record', version: 1 },
    to: {
      path: 'plugins/index/src/worker.ts',
      symbol: '@definePlugin.prepare>@command',
      surface: 'plugin:lab.index'
    },
    citations: [
      { role: 'site', path: 'plugins/notes/src/save.ts' },
      { role: 'declaration', path: 'plugins/index/quirky-plugin.json' },
      { role: 'registration', path: 'plugins/index/src/worker.ts' },
      { role: 'target', path: 'plugins/index/src/worker.ts' }
    ]
  })
  expect(going('downstream', result).at(-1)).toMatchObject({
    at: 'plugins/index/src/record.ts#record'
  })
  const contract = await trace({ ...RECORD, version: 1, consumer: 'lab.notes' })
  expect(contract.evidence).toEqual({ declared: 'yes', registered: 'yes', callers: 'production' })
})

it.each([
  [{ ...RECORD, version: 2 }, 'incompatible_version', 'no'],
  [{ ...RECORD, version: 1, consumer: 'quirky.host' }, 'consumer_not_allowed', 'yes'],
  [{ ...RECORD, version: 1, consumer: 'lab.other' }, 'consumer_absent', 'no'],
  [{ ...RECORD, provider: 'lab.gone', consumer: 'lab.notes' }, 'provider_absent', 'no'],
  [{ ...RECORD, name: 'erase' }, 'operation_not_provided', 'no']
])('refuses the request %j as the host would', async (start, reason, declared) => {
  const { trace } = await indexed(PLUGIN_WORKSPACE)
  const result = await trace(start)
  expect(result.steps[0]).toMatchObject({ kind: 'entry', status: 'unresolved', reason, to: null })
  expect(result.evidence).toMatchObject({ declared, registered: 'no' })
  expect(going('downstream', result)).toEqual([])
})

it('finds the handler of a live resource through its declaration', async () => {
  const { trace } = await indexed({
    'plugins/builds/quirky-plugin.json': JSON.stringify({
      publisher: 'lab',
      id: 'builds',
      contributes: {
        liveResources: [
          {
            type: 'build',
            keyspace: 1,
            handler: 'live.build',
            versions: [{ schema: 1, fields: ['title'] }],
            consumers: ['lab.board']
          }
        ]
      }
    }),
    'plugins/builds/src/worker.ts': `import { definePlugin } from '@quirky/plugin-sdk'
import { readBuild } from './build'

export default definePlugin({
  prepare(registry) {
    registry.command('live.build', async (_context, input) => readBuild(input))
  }
})
`,
    'plugins/builds/src/build.ts': 'export function readBuild(input: unknown) { return input }\n'
  })
  const via = { transport: 'plugin-command', provider: 'lab.builds', name: 'live.build' }
  const result = await trace(via)
  expect(result.evidence).toEqual({ declared: 'yes', registered: 'yes', callers: 'none' })
  expect(result.steps.find(({ direction }) => direction === 'upstream')).toMatchObject({
    kind: 'declaration',
    reason: 'declared_live_resource',
    target: 'build',
    via,
    citations: [{ role: 'declaration', path: 'plugins/builds/quirky-plugin.json' }]
  })
})

it('keeps requests it cannot resolve visible', async () => {
  const send = (fields: string) => `  await context.requests.send({ ${fields} })\n`
  const { trace } = await indexed({
    ...PLUGIN_WORKSPACE,
    'plugins/notes/src/loose.ts': `export async function loose(context, input) {
${send("pluginKey: 'lab.gone', name: 'record', version: 1")}${send(
      "pluginKey: 'lab.index', name: 'record', version: 2"
    )}${send("pluginKey: 'lab.index', name: input.name, version: 1")}}\n`
  })
  const { steps } = await trace({ path: 'plugins/notes/src/loose.ts', symbol: 'loose' })
  const crossings = steps.filter(({ direction }) => direction === 'downstream')
  expect(crossings).toMatchObject([
    { status: 'unresolved', reason: 'provider_absent', to: null },
    { status: 'unresolved', reason: 'incompatible_version', to: null },
    {
      status: 'dynamic',
      reason: 'dynamic_name',
      to: null,
      candidates: [{ symbol: 'lab.index record@1' }, { symbol: 'lab.index scope.start@1' }]
    }
  ])
})

const sender = (wrap: (call: string) => string) =>
  wrap(
    "context.requests.send({ pluginKey: 'lab.index', name: 'scope.start', version: 1, input: {} })"
  )

it('tells a declaration, a registration and a production caller apart', async () => {
  const start = { ...START, version: 1, consumer: 'lab.notes' }
  // A test of the function behind the operation is there from the beginning.
  const alone = await indexed(PLUGIN_WORKSPACE)
  expect((await alone.trace(start)).evidence).toEqual({
    declared: 'yes',
    registered: 'unproven',
    callers: 'none'
  })
  const tested = await indexed({
    ...PLUGIN_WORKSPACE,
    'plugins/notes/src/launch.test.ts': sender((call) => `it('launches', () => ${call})\n`)
  })
  expect((await tested.trace(start)).evidence.callers).toBe('tests_only')
  const used = await indexed({
    ...PLUGIN_WORKSPACE,
    'plugins/notes/src/launch.ts': sender(
      (call) => `export function launch(context) { return ${call} }\n`
    )
  })
  expect((await used.trace(start)).evidence.callers).toBe('production')
  const impact = await used.impact({ path: 'plugins/index/src/start.ts', symbol: 'start' })
  expect(going('upstream', impact)).toContainEqual({
    at: 'plugins/notes/src/launch.ts#launch',
    kind: 'may_dispatch',
    status: 'candidate'
  })
})

it('proves the caller but no registration when two computed names fit', async () => {
  const worker = 'plugins/index/src/worker.ts'
  const loop = (name: string) => `for (const name of ['${name}']) {
      registry.command(\`provide.\${name}\`, async (_context, input) => input)
    }
    `
  const { trace } = await indexed({
    ...PLUGIN_WORKSPACE,
    [worker]: PLUGIN_WORKSPACE[worker]!.replace('for (const', `${loop('other')}for (const`),
    'plugins/notes/src/launch.ts': sender(
      (call) => `export function launch(context) { return ${call} }\n`
    )
  })
  const result = await trace({ ...START, version: 1, consumer: 'lab.notes' })
  const starts = result.steps.filter(({ direction }) => direction === 'start')
  expect(starts.map(({ status, reason }) => [status, reason])).toEqual([
    ['ambiguous', 'computed_name'],
    ['ambiguous', 'computed_name']
  ])
  expect(result.evidence).toEqual({
    declared: 'yes',
    registered: 'unproven',
    callers: 'production'
  })
})

it('lists every handler of a channel that has two', async () => {
  const { trace } = await indexed({
    ...APP_WORKSPACE,
    'src/main/ipc/other.ts': `import { ipcMain } from 'electron'
ipcMain.handle('plugins:list', () => [])
`
  })
  const result = await trace({ transport: 'electron-ipc', name: 'plugins:list' })
  expect(going('start', result)).toEqual([
    { at: 'src/main/ipc/other.ts#@handle', kind: 'entry', status: 'ambiguous' },
    {
      at: 'src/main/ipc/plugins.ts#registerPlugins>@handle',
      kind: 'entry',
      status: 'ambiguous'
    }
  ])
})

it('joins a literal with a constant that another file holds, and a template that fits', async () => {
  const { trace } = await indexed({
    'src/shared/channels.ts': `export const FILES = { read: 'files:read', other: 'files:other' } as const
export const CHANGED = 'files:changed'
`,
    'src/main/ipc/files.ts': `import { ipcMain } from 'electron'
import { CHANGED, FILES } from '../../shared/channels'
ipcMain.handle(FILES.read, () => 'text')
ipcMain.handle(CHANGED, () => null)
`,
    'src/preload/files.ts': `import { ipcRenderer } from 'electron'
export const read = () => ipcRenderer.invoke('files:read')
export const any = (kind: string) => ipcRenderer.invoke(\`files:\${kind}\`)
export const own = (kind: string) => ipcRenderer.invoke(\`folders:\${kind}\`)
`
  })
  const sender = await trace({ path: 'src/preload/files.ts', symbol: 'read' })
  expect(going('downstream', sender)).toEqual([
    { at: 'src/main/ipc/files.ts#@handle', kind: 'may_dispatch', status: 'resolved' }
  ])
  const handler = await trace({ transport: 'electron-ipc', name: 'files:read' })
  expect(going('start', handler)).toEqual([
    { at: 'src/main/ipc/files.ts#@handle', kind: 'entry', status: 'resolved' }
  ])
  expect(going('upstream', handler)).toEqual([
    { at: 'src/preload/files.ts#read', kind: 'may_dispatch', status: 'resolved' },
    { at: 'src/preload/files.ts#any', kind: 'may_dispatch', status: 'candidate' }
  ])
  const changed = await trace({ transport: 'electron-ipc', name: 'files:changed' })
  expect(going('start', changed)).toMatchObject([{ at: 'src/main/ipc/files.ts#@handle#2' }])
})

it('reads a plugin request whose fields are constants of another file', async () => {
  const send = (version: string) =>
    `context.requests.send({ pluginKey: INDEX, name: RECORD, version: ${version}, input: {} })`
  const { trace } = await indexed({
    ...PLUGIN_WORKSPACE,
    'plugins/notes/src/names.ts': `export const INDEX = 'lab.index'
export const RECORD = 'record'
`,
    'plugins/notes/src/ask.ts': `import { INDEX, RECORD } from './names'
export function ask(context) { return ${send('1')} }
export function askAny(context, version) { return ${send('version')} }
`
  })
  const crossing = async (symbol: string) => {
    const { steps } = await trace({ path: 'plugins/notes/src/ask.ts', symbol })
    return steps.find(({ direction }) => direction === 'downstream')
  }
  const to = { path: 'plugins/index/src/worker.ts' }
  expect(await crossing('ask')).toMatchObject({ status: 'resolved', to })
  // The host compares the version, so one nobody can read proves nothing.
  expect(await crossing('askAny')).toMatchObject({
    status: 'candidate',
    reason: 'computed_version',
    to
  })
})

it('does not guess which emitter an event name belongs to', async () => {
  const { trace } = await indexed({
    ...APP_WORKSPACE,
    'src/main/other.ts': `import { EventEmitter } from 'node:events'
const others = new EventEmitter()
export function announce() { others.emit('read') }
`
  })
  const { steps } = await trace({ path: 'src/main/other.ts', symbol: 'announce' })
  expect(steps.at(-1)).toMatchObject({
    direction: 'downstream',
    status: 'dynamic',
    reason: 'receiver_unknown',
    candidates: [
      { path: 'src/main/plugins/changes.ts', symbol: null },
      { path: 'src/main/plugins/changes.ts', symbol: 'watch' }
    ]
  })
})

it('says which limit cut an answer short', async () => {
  const { trace, impact } = await indexed(APP_WORKSPACE)
  const start = { path: 'src/main/plugins/plugin-list.ts', symbol: 'listPlugins' }
  expect(await impact(start, { depth: 1 })).toMatchObject({ status: 'partial', limits: ['depth'] })
  const few = await impact(start, { nodes: 2 })
  expect(few).toMatchObject({ status: 'partial', limits: ['nodes'], total: 2 })
  expect(few.omitted.unvisited).toBeGreaterThan(0)
  expect(await trace({ path: start.path, symbol: 'gone' })).toMatchObject({
    status: 'empty',
    reason: 'start_not_found',
    steps: []
  })

  let clock = 0
  const slow = await indexed(APP_WORKSPACE, { now: () => (clock += 5000) })
  expect(await slow.impact(start)).toMatchObject({ status: 'partial', limits: ['time'], total: 1 })
  const small = await indexed(APP_WORKSPACE, { sourceBytes: 1 })
  expect(await small.impact({ transport: 'runtime-rpc', name: 'plugins.list' })).toMatchObject({
    status: 'partial',
    reason: 'limit_reached',
    limits: ['source_bytes'],
    steps: []
  })
})

it('ends a question when the plugin stops', async () => {
  const running = new AbortController()
  const { trace } = await indexed(APP_WORKSPACE, { signal: running.signal })
  running.abort()
  expect(await trace({ transport: 'runtime-rpc', name: 'plugins.list' })).toMatchObject({
    status: 'unavailable',
    reason: 'cancelled',
    steps: []
  })
})

it('pages without a gap and never continues in another generation', async () => {
  const count = 150
  const names = Array.from({ length: count }, (_, at) => `step${at}`)
  const { host, index, refresh, trace } = await indexed({
    'many.ts': `${names.map((name) => `function ${name}() {}`).join('\n')}
export function many() {
  ${names.map((name) => `${name}()`).join('\n  ')}
}
`
  })
  const start = { path: 'many.ts', symbol: 'many' }
  const options = { nodes: 400 }
  const first = await trace(start, options)
  expect(first.cursor).not.toBeNull()
  const seen = [...first.steps]
  for (let { cursor } = first; cursor !== null;) {
    const page = await trace(start, { ...options, cursor })
    expect(page.total).toBe(count + 1)
    seen.push(...page.steps)
    cursor = page.cursor
  }
  expect(seen).toHaveLength(count + 1)
  expect(new Set(seen.map(({ id }) => id)).size).toBe(count + 1)

  const stale = { status: 'stale', reason: 'cursor_of_another_question', steps: [] }
  const { cursor } = first
  expect(await trace(start, { ...options, depth: 2, cursor })).toMatchObject(stale)
  const missing = cursor!.replace(/[^.]+$/, '0'.repeat(32))
  expect(await trace(start, { ...options, cursor: missing })).toMatchObject({
    status: 'stale',
    reason: 'answer_changed'
  })
  host.state.disk.set('many.ts', `${host.state.disk.get('many.ts')}\n// changed`)
  expect(await trace(start, { ...options, requireCurrent: true })).toMatchObject({
    status: 'stale',
    reason: 'workspace_changed'
  })
  await refresh()
  expect(await trace(start, { ...options, cursor })).toMatchObject(stale)
  const old = { generationId: first.generation!.id }
  expect(await trace(start, { ...options, index: old })).toMatchObject({
    status: 'unavailable',
    reason: 'generation_unavailable'
  })
  expect(await trace(start, { index: { ...index, tree: 'head' } })).toMatchObject({
    status: 'unavailable',
    reason: 'not_indexed'
  })
})

it('keeps indexes apart when HEAD left both of their bases at the same commit', async () => {
  const { host, call, trace } = await indexed(APP_WORKSPACE)
  const views = ['b', 'c'].map((base) => ({
    workspaceId: host.workspaceId,
    tree: 'base',
    base: base.repeat(40)
  }))
  for (const [at, view] of views.entries()) {
    const answer = await call('refresh_index', { operationId: `operation-${at}`, ...view })
    expect(answer).toMatchObject({ ok: true, value: { status: 'ready' } })
  }
  const start = { transport: 'electron-ipc', name: 'plugins:list' }
  for (const index of views) {
    expect(await trace(start, { index })).toMatchObject({ status: 'ok' })
    expect(await trace(start, { index, requireCurrent: true })).toMatchObject({ status: 'ok' })
  }
  host.state.disk.set('src/main/ipc/plugins.ts', '')
  for (const index of views) {
    expect(await trace(start, { index, requireCurrent: true })).toMatchObject({
      status: 'stale',
      reason: 'workspace_changed'
    })
  }
})

it.each([{ tree: 'base' }, { base: 'b'.repeat(40) }, { tree: 'head', base: 'b'.repeat(40) }])(
  'refuses the view %j in a question like in a refresh',
  async (view) => {
    const { host, call } = indexedWorkspace(APP_WORKSPACE)
    const { workspaceId } = host
    const index = { workspaceId, ...view }
    const traced = { index, start: { path: 'src/main/ipc/plugins.ts' } }
    const compared = { before: index, after: { workspaceId } }
    for (const [name, input] of Object.entries({
      index_status: index,
      trace_flow: traced,
      compare_behavior: compared,
      cited_summary: { question: { ask: 'trace_flow', ...traced } }
    })) {
      expect(await call(name, input)).toMatchObject({ ok: false, code: 'invalid_argument' })
    }
    expect(host.state.opened).toBe(0)
  }
)
