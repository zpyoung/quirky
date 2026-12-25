import { expect, it } from 'vitest'
import { provideBehavior } from './behavior-provider'
import { BASE_COMMIT } from './fixtures/compared-sources'
import { indexedWorkspace } from './fixtures/indexed-workspace'
import type { IndexContext } from './refresh/index-context'

const FILES = {
  before: { 'src/a.ts': 'export function save(id) { if (id) { fetch(id) } }' },
  after: { 'src/a.ts': 'export function save(id) { if (!id) { fetch(id) } }' }
}

async function setup() {
  const workspace = indexedWorkspace(FILES.after, undefined, { base: FILES.before })
  const before = await workspace.refresh({ tree: 'base', base: BASE_COMMIT })
  const after = await workspace.refresh()
  const input = { before: { generationId: before }, after: { generationId: after }, quotes: true }
  return { ...workspace, input, context: workspace.host.context(workspace.directory) }
}

it('gives a tool, a window and a paired phone the same comparison', async () => {
  const { directory, host, open, call, input } = await setup()
  const tool = await call('compare_behavior', input)
  expect(tool).toMatchObject({ ok: true, value: { status: 'ok', total: 1 } })
  for (const kind of ['desktop', 'paired-device', 'plugin'] as const) {
    const value = await provideBehavior(host.context(directory, kind), input, open)
    expect({ ok: true, value }).toEqual(tool)
  }
})

it('answers nobody the host did not check, and nothing about another project', async () => {
  const { directory, host, open, input, context } = await setup()
  const ask = (asking: IndexContext, raw: unknown = input) => provideBehavior(asking, raw, open)
  await expect(ask(host.context(directory, 'job'))).rejects.toThrow('scope_denied')
  await expect(ask(context, { ...input, root: '/etc' })).rejects.toThrow('invalid_argument')

  const catalog = await context.projects.catalog()
  const other: IndexContext = {
    ...context,
    invocation: { kind: 'desktop', subject: 'test', projectKeys: ['project:p2'] },
    projects: {
      catalog: async () => ({
        ...catalog,
        approved: [...catalog.approved, 'project:p2'],
        projects: [...catalog.projects, { id: 'p2', displayName: 'Other', sourceRepoIds: [] }]
      })
    }
  }
  expect(await ask(other)).toMatchObject({
    status: 'unavailable',
    before: null,
    after: null,
    changes: []
  })
})

it('drops a comparison when the grant ends while its sources are read', async () => {
  const { host, open, input, context } = await setup()
  host.state.reads.length = 0
  host.state.beforeRead = () => {
    host.state.granted = false
  }
  await expect(provideBehavior(context, input, open)).rejects.toThrow('scope_denied')
  expect(host.state.reads).toEqual(['src/a.ts'])
  expect(host.state.pinned.size).toBe(0)
})
