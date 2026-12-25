import { expect, it } from 'vitest'
import { APP_WORKSPACE } from './fixtures/flow-workspace'
import { indexedWorkspace } from './fixtures/indexed-workspace'
import { provideFlow } from './flow-provider'
import type { IndexContext } from './refresh/index-context'

const start = { transport: 'electron-ipc', name: 'plugins:list' }

it.each(['trace_flow', 'change_impact'] as const)(
  'gives a tool and a native client the same answer to %s',
  async (operation) => {
    const { directory, host, open, call, refresh } = indexedWorkspace(APP_WORKSPACE)
    const input = { index: { generationId: await refresh() }, start, nodes: 2 }
    const tool = await call(operation, input)
    expect(tool).toMatchObject({ ok: true, value: { status: 'partial', limits: ['nodes'] } })
    for (const kind of ['desktop', 'paired-device', 'plugin'] as const) {
      const value = await provideFlow(operation, host.context(directory, kind), input, open)
      expect({ ok: true, value }).toEqual(tool)
    }
  }
)

it('answers nobody the host did not check, and nothing about another project', async () => {
  const { directory, host, open, refresh } = indexedWorkspace(APP_WORKSPACE)
  const input = { index: { generationId: await refresh() }, start }
  const context = host.context(directory)
  const ask = (asking: IndexContext, raw: unknown = input) =>
    provideFlow('trace_flow', asking, raw, open)
  await expect(ask(host.context(directory, 'job'))).rejects.toThrow('scope_denied')
  await expect(ask({ ...context, invocation: undefined })).rejects.toThrow('scope_denied')
  await expect(ask(context, { ...input, path: '/etc' })).rejects.toThrow('invalid_argument')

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
    reason: 'generation_unavailable',
    steps: []
  })
  expect(await ask(context)).toMatchObject({ status: 'ok' })
})

it('drops an answer when the grant ends while it is put together', async () => {
  const { directory, host, open, refresh } = indexedWorkspace(APP_WORKSPACE)
  const input = { index: { generationId: await refresh() }, start }
  const context = host.context(directory)
  let asked = 0
  const ending: IndexContext = {
    ...context,
    projects: {
      catalog: () => {
        asked += 1
        host.state.granted = asked === 1
        return context.projects.catalog()
      }
    }
  }
  await expect(provideFlow('trace_flow', ending, input, open)).rejects.toThrow('scope_denied')
  expect(asked).toBe(2)
})
