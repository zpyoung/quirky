import { describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../core'

// The handler would read the real host list; these cases only decide who may ask.
vi.mock('../../../mcp-servers/mcp-host-list', () => ({
  addMcpServers: vi.fn(),
  mcpHostListTargets: vi.fn(),
  mcpServerDetails: vi.fn(),
  readMcpHostList: vi.fn(),
  removeMcpServer: vi.fn(),
  setMcpAgentDelivery: vi.fn(),
  setMcpServerAgentEnabled: vi.fn(),
  setMcpServerWorkspaces: vi.fn(),
  updateMcpServer: vi.fn(),
  openMcpServerForLaunch: vi.fn(async () => ({
    kind: 'on',
    config: { name: 'gh', url: 'https://x.dev/mcp', headers: { Authorization: 'secret' } }
  }))
}))

const { MCP_SERVER_METHODS } = await import('./mcp-servers')

async function connect(context: Partial<RpcContext>): Promise<unknown> {
  const method = MCP_SERVER_METHODS.find((entry) => entry.name === 'mcpServers.connect')
  if (!method?.params) {
    throw new Error('mcpServers.connect is not registered')
  }
  const params = method.params.parse({ id: 'server-0001', agent: 'claude', workspaceId: null })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the caller fields given here.
  return method.handler(params as never, context as RpcContext)
}

describe('mcpServers.connect', () => {
  it.each<[string, Partial<RpcContext>]>([
    ['a runtime client with no paired device', { clientKind: 'runtime' }],
    [
      'a paired runtime client',
      {
        caller: { kind: 'paired-device', deviceId: 'd' },
        clientKind: 'runtime',
        pairedDeviceId: 'd'
      }
    ],
    ['a phone', { caller: { kind: 'paired-device', deviceId: 'p' }, clientKind: 'mobile' }],
    ['the desktop window', { caller: { kind: 'desktop' } }],
    ['a caller with no identity at all', {}],
    [
      'a local-cli stamp on a remote transport',
      { caller: { kind: 'local-cli' }, clientKind: 'runtime' }
    ]
  ])('refuses %s, since the answer carries saved values', async (_name, context) => {
    await expect(connect(context)).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })
  })

  it('answers this host’s own CLI with the opened server', async () => {
    await expect(connect({ caller: { kind: 'local-cli' } })).resolves.toEqual({
      on: true,
      url: 'https://x.dev/mcp',
      headers: { Authorization: 'secret' }
    })
  })
})
