import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_PROMPT_EFFECT_TIMEOUT_MS } from '../../shared/orchestration-timing-budgets'
import { TERMINAL_GUARDED_PROMPT_CAPABILITY } from '../../shared/terminal-guarded-prompt-capability'
import { callRuntimeEnvironment } from '../ipc/runtime-environments/runtime-environment-transport-routing'
import { createRuntime } from '../runtime/quirky-runtime-test-fixtures.spec'
import { AvatarAgentMessenger } from './avatar-agent-message'
import { createAvatarRpcPort } from './avatar-rpc-dispatch'

vi.mock('../runtime/rpc/dispatcher', () => ({ RpcDispatcher: vi.fn() }))
vi.mock('../ipc/runtime-environments/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: vi.fn()
}))

const HOST = 'runtime:paired-host'
const PROMPT = {
  terminal: 'term-1',
  text: 'From your avatar:\nProceed with the existing service.',
  enter: true,
  agentPrompt: true,
  requireAgentStatus: 'sendable'
}

function remoteMessenger() {
  const rpc = createAvatarRpcPort({
    runtime: createRuntime(),
    userDataPath: '/tmp/avatar-remote-prompt',
    sessionId: () => 'avatar-session'
  })
  const messenger = new AvatarAgentMessenger({
    rpc,
    agent: {
      presence: async () => ({ focused: false, lastPersonInputAt: null }),
      sendChat: async () => undefined,
      noteTerminalWrite: () => undefined
    },
    now: () => Date.now()
  })
  return {
    rpc,
    send: () => messenger.send(HOST, { kind: 'terminal', handle: 'term-1' }, 'Proceed.')
  }
}

describe('avatar remote terminal submission', () => {
  beforeEach(() => {
    vi.mocked(callRuntimeEnvironment).mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([false, true])(
    'waits beyond paste settlement and verification on a legacy host: %s',
    async (legacy) => {
      vi.useFakeTimers()
      const stallAfterMs = 8_000 + AGENT_PROMPT_EFFECT_TIMEOUT_MS
      vi.mocked(callRuntimeEnvironment).mockImplementation(
        async (_path, _host, method, _params, timeoutMs) => {
          if (legacy && method === 'avatarAgent.message') {
            return {
              id: 'old-schema',
              ok: false,
              error: { code: 'invalid_argument', message: 'Older message schema' }
            }
          }
          if (method === 'status.get') {
            return {
              id: 'status',
              ok: true,
              result: { capabilities: [TERMINAL_GUARDED_PROMPT_CAPABILITY] },
              _meta: { runtimeId: 'remote-runtime' }
            }
          }
          expect(timeoutMs).toBeGreaterThan(stallAfterMs)
          await new Promise((resolve) => setTimeout(resolve, stallAfterMs))
          return {
            id: 'send',
            ok: false,
            error: { code: 'runtime_error', message: 'agent_prompt_stalled' }
          }
        }
      )
      const terminal = remoteMessenger()
      const refused = expect(terminal.send()).rejects.toMatchObject({
        code: 'avatar_state_changed',
        message: expect.stringContaining('inspect the terminal before retrying')
      })

      await vi.advanceTimersByTimeAsync(stallAfterMs)
      await refused

      expect(callRuntimeEnvironment).toHaveBeenCalledTimes(legacy ? 3 : 1)
    }
  )

  it.each([
    Object.assign(new Error('Timed out waiting for the remote Quirky runtime.'), {
      code: 'runtime_timeout'
    }),
    new Error('Timed out waiting for the remote Quirky runtime.')
  ])(
    'treats an expired prompt RPC as unconfirmed submission without retrying: %s',
    async (error) => {
      vi.mocked(callRuntimeEnvironment).mockImplementation(async (_path, _host, method) => {
        if (method === 'status.get') {
          return {
            id: 'status',
            ok: true,
            result: { capabilities: [TERMINAL_GUARDED_PROMPT_CAPABILITY] },
            _meta: { runtimeId: 'remote-runtime' }
          }
        }
        throw error
      })

      await expect(remoteMessenger().send()).rejects.toMatchObject({
        code: 'avatar_state_changed',
        message: expect.stringContaining("Don't start another agent to resend it.")
      })
      expect(callRuntimeEnvironment).toHaveBeenCalledTimes(1)
    }
  )

  it('preserves unreachable-host errors for connection failures before submission', async () => {
    vi.mocked(callRuntimeEnvironment).mockRejectedValue(new Error('Connection refused'))

    await expect(remoteMessenger().rpc.call(HOST, 'terminal.send', PROMPT)).rejects.toMatchObject({
      code: 'host_unreachable',
      unreachable: true
    })
  })

  it('keeps ordinary and legacy terminal writes on the normal RPC budget', async () => {
    vi.mocked(callRuntimeEnvironment).mockRejectedValue(
      Object.assign(new Error('Timed out waiting for the remote Quirky runtime.'), {
        code: 'runtime_timeout'
      })
    )
    const { rpc } = remoteMessenger()

    await expect(
      rpc.call(HOST, 'terminal.send', {
        terminal: 'term-1',
        enter: true,
        requireAgentStatus: 'sendable'
      })
    ).rejects.toMatchObject({ code: 'host_unreachable' })
    expect(callRuntimeEnvironment).toHaveBeenCalledWith(
      '/tmp/avatar-remote-prompt',
      'paired-host',
      'terminal.send',
      { terminal: 'term-1', enter: true, requireAgentStatus: 'sendable' },
      undefined
    )
  })
})
