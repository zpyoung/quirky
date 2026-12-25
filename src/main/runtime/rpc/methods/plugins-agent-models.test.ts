import { afterEach, expect, it, vi } from 'vitest'
import type { PluginService } from '../../../plugins/plugin-service'
import { eraseRpcMethods, type RpcContext } from '../core'
import { PLUGIN_METHODS, setPluginServiceForRpc } from './plugins'

const PLUGIN = 'quirky.pi-durable'
const agentRow = (id: string, driver = 'pi-durable') => ({
  pluginKey: PLUGIN,
  subject: { kind: 'agent', id },
  title: id,
  agent: { driver }
})
const approval = {
  pluginKey: PLUGIN,
  provider: 'custom',
  model: 'stand-in-model',
  endpoint: 'http://127.0.0.1:9',
  efforts: [],
  contextWindow: 100_000,
  maxOutputTokens: 4_096
}
const requests = {
  'plugins.agentModels': { pluginKey: PLUGIN },
  'plugins.approveAgentModel': approval,
  'plugins.removeAgentModel': { pluginKey: PLUGIN, model: 'custom/stand-in-model' }
}

function call(name: string, params: unknown, extra: Partial<RpcContext> = {}): Promise<unknown> {
  const found = eraseRpcMethods(PLUGIN_METHODS).find((entry) => entry.name === name)
  if (!found || 'stream' in found) {
    throw new Error(`missing ${name}`)
  }
  const runtime = { isPluginOwnerHeadless: () => false, verifiedTerminalAgent: () => null }
  return Promise.resolve(
    found.handler(params, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the model methods call only these two runtime members.
      runtime: runtime as unknown as RpcContext['runtime'],
      caller: { kind: 'local-cli' },
      ...extra
    })
  )
}

function install(rows: ReturnType<typeof agentRow>[]) {
  const service = { whenReady: async () => {}, approvals: { rows: vi.fn(async () => rows) } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the model methods read only whenReady and approvals.
  setPluginServiceForRpc(service as unknown as PluginService)
  return service.approvals.rows
}

afterEach(() => setPluginServiceForRpc(null))

it.each([
  ['a paired device', { caller: { kind: 'paired-device' as const, deviceId: 'phone' } }],
  ['the desktop bridge', { caller: { kind: 'desktop' as const } }],
  ['an agent chat', { orchestrationCompatibilityEvidence: { agentSessionId: 'session' } }]
])('lets %s neither see nor change what a model may spend', async (_name, extra) => {
  const rows = install([agentRow('pi-durable')])
  for (const [name, params] of Object.entries(requests)) {
    await expect(call(name, params, extra)).rejects.toThrow('scope_denied')
  }
  expect(rows).not.toHaveBeenCalled()
})

it('changes nothing on a host whose person has a window to decide in', async () => {
  install([agentRow('pi-durable')])
  await expect(call('plugins.approveAgentModel', approval)).resolves.toEqual({
    kind: 'needs-headless-host'
  })
  await expect(
    call('plugins.removeAgentModel', requests['plugins.removeAgentModel'])
  ).resolves.toEqual({ kind: 'needs-headless-host' })
})

it('names an agent only when it takes models and is the one meant', async () => {
  install([agentRow('other', 'pi-rpc')])
  await expect(call('plugins.approveAgentModel', approval)).rejects.toThrow(
    'plugin_agent_takes_no_models'
  )
  install([agentRow('one'), agentRow('two')])
  await expect(call('plugins.approveAgentModel', approval)).rejects.toThrow(
    'plugin_agent_ambiguous'
  )
  await expect(call('plugins.approveAgentModel', { ...approval, agent: 'two' })).resolves.toEqual({
    kind: 'needs-headless-host'
  })
})
