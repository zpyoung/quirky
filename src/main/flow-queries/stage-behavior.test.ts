import { expect, it, vi } from 'vitest'
import { BASE_COMMIT } from '../../../plugins/code-intelligence/src/fixtures/compared-sources'
import { FakeWorkstreamsProvider } from '../../../plugins/pipelines/src/contracts/fake-workstreams-provider'
import { createFakeScopePort } from '../../../plugins/pipelines/src/engine/scope-port'
import { readStageBehavior } from '../../../plugins/pipelines/src/stage-behavior'
import { sendPluginRequest } from '../plugins/plugin-requests'
import { readCitedAnswer } from './cited-answer'
import { bundledPlugin, indexedAnalyzer } from './indexed-analyzer.test-fixture'

const member = {
  memberKey: 'app',
  workspaceId: 'worktree:w1',
  hostId: 'local',
  repoId: 'r1',
  label: 'App',
  kind: 'git' as const,
  ownership: 'owned' as const,
  remote: false
}

async function setup() {
  const analyzer = indexedAnalyzer(
    { 'src/save.ts': 'export function save(id) { if (!id) { fetch(id) } }' },
    { base: { 'src/save.ts': 'export function save(id) { if (id) { fetch(id) } }' } }
  )
  await analyzer.refresh({ tree: 'base', base: BASE_COMMIT })
  await analyzer.refresh()
  const { projectKey, plugin, ensure } = analyzer
  const scopes = new FakeWorkstreamsProvider()
  scopes.seedScope({ scopeId: 'ws-1', projectKey, members: [member] })
  const caller = bundledPlugin('pipelines', [projectKey])
  const send = vi.fn((request: unknown) =>
    sendPluginRequest(
      caller,
      request,
      (key) => (key === caller.pluginKey ? caller : (plugin() ?? undefined)),
      () => true,
      ensure
    )
  )
  const read = (input: Record<string, unknown> = {}, runEpoch = 1) =>
    readStageBehavior(
      { requests: { send, verify: async () => true } },
      {
        runs: {
          getRun: (key, runId) =>
            key === projectKey && runId === 'run-1'
              ? { scopeId: 'ws-1', scopeEpoch: runEpoch }
              : null
        },
        scope: createFakeScopePort(scopes)
      },
      projectKey,
      { runId: 'run-1', baseline: BASE_COMMIT, ...input }
    )
  return { ...analyzer, scopes, send, read }
}

it('gives a stage reviewer the comparison that a prompt of the host gets', async () => {
  const { read, plugins } = await setup()
  const host = await readCitedAnswer(
    {
      workspace: { workspaceId: 'w1' },
      question: { ask: 'compare_behavior', baseline: { commit: BASE_COMMIT } },
      maxBytes: 3000
    },
    plugins,
    { kind: 'desktop', subject: 'test' }
  )
  expect(host).toMatchObject({ answered: true, total: 1 })
  const { text, citations } = Object(host)
  expect(await read()).toMatchObject({ status: 'ok', memberKey: 'app', text, citations })
})

it('names a limitation when the provider or its grant is missing', async () => {
  const { read, state, invokeCommand } = await setup()
  invokeCommand.mockClear()
  state.granted = ['project:p2']
  expect(await read()).toMatchObject({ status: 'unavailable', reason: 'not_granted' })
  state.installed = false
  expect(await read()).toMatchObject({ status: 'unavailable', reason: 'not_enabled' })
  expect(invokeCommand).not.toHaveBeenCalled()
})

it('asks only about a local workspace of the run', async () => {
  const { read, scopes, send, projectKey } = await setup()
  await expect(read({ runId: 'run-2' })).rejects.toThrow('run_not_found')
  expect(await read({}, 2)).toMatchObject({ reason: 'scope_unavailable' })
  expect(await read({ memberKey: 'other' })).toMatchObject({ reason: 'choose_member' })
  await expect(read({ workspaceId: 'worktree:w2' })).rejects.toThrow('Unrecognized key')
  scopes.seedScope({ scopeId: 'ws-1', projectKey, members: [{ ...member, remote: true }] })
  expect(await read()).toMatchObject({ reason: 'remote' })
  expect(send).not.toHaveBeenCalled()
})
