import { expect, it, vi } from 'vitest'
import { eraseRpcMethods, type RpcContext } from '../core'
import { TRAJECTORY_STORE_METHODS } from './trajectory-store'

const configure = vi.hoisted(() => vi.fn(async () => ({ state: 'disabled' })))
vi.mock('../../../trajectory-store/trajectory-store-host', () => ({
  trajectoryStoreOwner: () => ({ configure })
}))

const method = eraseRpcMethods(TRAJECTORY_STORE_METHODS).find(
  ({ name }) => name === 'trajectoryStore.configure'
)

function call(extra: Partial<RpcContext>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only this runtime member.
  const runtime = { verifiedTerminalAgent: () => null } as unknown as RpcContext['runtime']
  const configuration = { engine: 'trajectdb', port: 47318, program: '/tmp/x', dataFolder: null }
  if (!method || 'stream' in method) {
    throw new Error('missing trajectoryStore.configure')
  }
  return method.handler(configuration, { runtime, ...extra })
}

it.each([
  ['a paired device', { caller: { kind: 'paired-device' as const, deviceId: 'phone' } }],
  ['the desktop window', { caller: { kind: 'desktop' as const } }],
  [
    'an agent chat',
    {
      caller: { kind: 'local-cli' as const },
      orchestrationCompatibilityEvidence: { agentSessionId: 'session' }
    }
  ]
])('does not let %s choose the program this host runs', async (_name, extra) => {
  await expect(call(extra)).rejects.toThrow('scope_denied')
  expect(configure).not.toHaveBeenCalled()
})
