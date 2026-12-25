import { expect, it } from 'vitest'
import { provideFailure } from './failure-provider'
import { indexedWorkspace } from './fixtures/indexed-workspace'
import type { IndexContext } from './refresh/index-context'

const SOURCE = `export async function save(id) { await fetch(id); done(id) }
export function done(id) { document.title = id }
`

async function setup() {
  const workspace = indexedWorkspace({ 'src/a.ts': SOURCE })
  const generationId = await workspace.refresh()
  const input = {
    index: { generationId },
    start: { path: 'src/a.ts', symbol: 'save' },
    target: { path: 'src/a.ts', range: [1, 39, 1, 48] },
    fault: 'unavailable'
  }
  return { ...workspace, input, context: workspace.host.context(workspace.directory) }
}

it('gives a tool, a window and a paired phone the same analysis', async () => {
  const { directory, host, open, call, input } = await setup()
  const tool = await call('analyze_failure', input)
  expect(tool).toMatchObject({
    ok: true,
    value: { status: 'ok', flows: [{ remote: 'uncertain' }] }
  })
  for (const kind of ['desktop', 'paired-device', 'plugin'] as const) {
    const value = await provideFailure(host.context(directory, kind), input, open)
    expect({ ok: true, value }).toEqual(tool)
  }
})

it('answers nobody the host did not check, and nothing about another project', async () => {
  const { directory, host, open, input, context } = await setup()
  const ask = (asking: IndexContext, raw: unknown = input) => provideFailure(asking, raw, open)
  await expect(ask(host.context(directory, 'job'))).rejects.toThrow('scope_denied')
  await expect(ask(context, { ...input, run: true })).rejects.toThrow('invalid_argument')
  await expect(ask(context, { ...input, fault: 'kill' })).rejects.toThrow('invalid_argument')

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
  const refused = await ask(other)
  expect(refused).toMatchObject({ status: 'unavailable', reason: 'generation_unavailable' })
  expect(JSON.stringify(refused)).not.toContain('src/a.ts')

  host.state.granted = false
  await expect(ask(context)).rejects.toThrow('scope_denied')
})

it('never reads the workspace again, unless it is asked for a current answer', async () => {
  const { host, open, input, context } = await setup()
  host.state.reads.length = 0
  host.state.disk.set('src/a.ts', 'export const save = null')
  expect(await provideFailure(context, input, open)).toMatchObject({ status: 'ok' })
  expect(host.state.reads).toEqual([])
  expect(await provideFailure(context, { ...input, requireCurrent: true }, open)).toMatchObject({
    status: 'stale',
    reason: 'workspace_changed'
  })
})
