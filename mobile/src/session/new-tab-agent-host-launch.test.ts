import { describe, expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-launch-runtime-capability'
import { AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY } from '../../../src/shared/agent-launch-picker-defaults'
import { TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY } from '../../../src/shared/terminal-quick-command-capabilities'
import { buildMobileQuickCommandLaunch } from '../terminal/quick-commands'
import type { RpcClient } from '../transport/rpc-client'
import { newChatLaunch, newChatLaunchAttempt } from './mobile-new-chat-launch'
import {
  launchNewTabAgentThroughHost,
  type NewTabAgentLaunchOptions
} from './new-tab-agent-host-launch'
import type { PendingSessionSelection } from './pending-session-selection'

// haptics imports react-native, which vitest can't parse
vi.mock('../platform/haptics', () => ({ triggerSuccess: vi.fn(), triggerError: vi.fn() }))

const CHAT_HOST = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
]

function requestParam(params: unknown, key: string): unknown {
  return params && typeof params === 'object' && key in params
    ? Object.getOwnPropertyDescriptor(params, key)?.value
    : undefined
}

function chatLaunchHarness(sendRequest: RpcClient['sendRequest']) {
  const client: RpcClient = {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  const onOutcomeUnknown = vi.fn()
  const reportCreateFailure = vi.fn()
  const pendingSelectionRef: { current: PendingSessionSelection | null } = { current: null }
  const launchWith = (
    options: NewTabAgentLaunchOptions,
    hostCapabilities: readonly string[] = CHAT_HOST
  ) =>
    launchNewTabAgentThroughHost({
      client,
      hostCapabilities,
      worktreeId: 'wt-1',
      agent: 'claude',
      options,
      lock: 'lock-1',
      pendingSelectionRef,
      fetchSessionTabs: async () => {},
      getSessionTabs: () => [],
      showToast: () => {},
      reportCreateFailure,
      setCreateError: () => {},
      onOutcomeUnknown
    })
  return {
    launch: (chat: ReturnType<typeof newChatLaunch>) => launchWith({ chat }),
    launchWith,
    onOutcomeUnknown,
    reportCreateFailure
  }
}

describe('launching a chat from the New tab composer', () => {
  it('sends a retried submission under the same operation and reservation', async () => {
    const sendRequest = vi.fn<RpcClient['sendRequest']>(async () => {
      throw new Error('Request timed out')
    })
    const { launch, onOutcomeUnknown } = chatLaunchHarness(sendRequest)
    const attempt = newChatLaunchAttempt('claude')

    await launch(newChatLaunch({ message: 'hi', attempt }))
    await launch(newChatLaunch({ message: 'hi', attempt }))

    const [first, second] = sendRequest.mock.calls.map(([, params]) => params)
    expect(requestParam(first, 'operationId')).toBe(attempt.operationId)
    expect(second).toEqual(first)
    expect(requestParam(first, 'sessionId')).toBe(attempt.reservation.sessionId)
    expect(onOutcomeUnknown).toHaveBeenCalledTimes(2)
  })

  it('starts a new operation for a submission that names no attempt', async () => {
    const sendRequest = vi.fn<RpcClient['sendRequest']>(async () => {
      throw new Error('Request timed out')
    })
    const { launch } = chatLaunchHarness(sendRequest)

    await launch(newChatLaunch({ message: 'hi' }))
    await launch(newChatLaunch({ message: 'hi' }))

    const [first, second] = sendRequest.mock.calls.map(([, params]) => params)
    expect(requestParam(second, 'operationId')).not.toBe(requestParam(first, 'operationId'))
    expect(requestParam(second, 'sessionId')).not.toBe(requestParam(first, 'sessionId'))
  })

  it('reports an unconfirmed launch as unknown, not as a failure the host reported', async () => {
    const sendRequest = vi.fn<RpcClient['sendRequest']>(async () => {
      throw new Error('Request timed out')
    })
    const { launch, onOutcomeUnknown, reportCreateFailure } = chatLaunchHarness(sendRequest)

    await expect(launch(newChatLaunch({ message: 'hi' }))).resolves.toBe(true)

    expect(onOutcomeUnknown).toHaveBeenCalledTimes(1)
    expect(reportCreateFailure).not.toHaveBeenCalled()
  })

  it('reports a refusal the host gave as a failure, not as unknown', async () => {
    const sendRequest = vi.fn<RpcClient['sendRequest']>(async () => ({
      id: '1',
      ok: false,
      error: { code: 'no_engine', message: 'No chat engine is available on this host.' },
      _meta: { runtimeId: 'r' }
    }))
    const { launch, onOutcomeUnknown, reportCreateFailure } = chatLaunchHarness(sendRequest)

    await launch(newChatLaunch({ message: 'hi' }))

    expect(onOutcomeUnknown).not.toHaveBeenCalled()
    expect(reportCreateFailure).toHaveBeenCalledWith('No chat engine is available on this host.')
  })
})

describe('launching a terminal with phone picker choices', () => {
  const terminalSessionOptions = { model: 'opus', effort: 'high', fastMode: 'true' }

  it('sends the picks to the owning host as a terminal launch', async () => {
    const send = vi.fn<RpcClient['sendRequest']>(async () => {
      throw new Error('Request timed out')
    })
    const { launchWith } = chatLaunchHarness(send)
    await launchWith({ terminalSessionOptions }, [
      ...CHAT_HOST,
      AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY
    ])
    expect(send.mock.calls[0]?.[1]).toMatchObject({
      surface: 'terminal',
      sessionOptions: terminalSessionOptions
    })
  })

  it('does not send the launch if the host would drop the choices', async () => {
    const send = vi.fn<RpcClient['sendRequest']>()
    const { launchWith } = chatLaunchHarness(send)
    await expect(launchWith({ terminalSessionOptions })).resolves.toBe(false)
    expect(send).not.toHaveBeenCalled()
  })
})

describe('launching a saved quick command from the phone', () => {
  const quickCommand = buildMobileQuickCommandLaunch({
    id: 'permission-fixture',
    label: 'Permission fixture',
    action: 'agent-prompt',
    agent: 'claude',
    prompt: 'Inert fixture text',
    launchOverrides: { optionValues: { permissionMode: 'ask' } }
  })
  if (!quickCommand) {
    throw new Error('Expected a usable fixture quick command')
  }

  it.each([false, true])(
    'sends saved launch picks only with host support (%s)',
    async (supported) => {
      const send = vi.fn<RpcClient['sendRequest']>().mockResolvedValue({
        id: '1',
        ok: false,
        error: { code: 'invalid_argument', message: 'Fixture stops at request validation.' },
        _meta: { runtimeId: 'fixture-runtime' }
      })
      const { launchWith } = chatLaunchHarness(send)
      const capabilities = supported
        ? [...CHAT_HOST, TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY]
        : CHAT_HOST
      await expect(launchWith(quickCommand.options, capabilities)).resolves.toBe(true)
      expect(send).toHaveBeenCalledOnce()
      const params = send.mock.calls[0]?.[1]
      expect(params).toMatchObject({ launchSource: 'quick_command' })
      if (supported) {
        expect(params).toHaveProperty('sessionOptions', { permissionMode: 'ask' })
      } else {
        expect(params).not.toHaveProperty('sessionOptions')
      }
    }
  )

  it('treats a wrong-host refusal as final instead of asking for a legacy fallback', async () => {
    const message = 'This request was meant for another Quirky.'
    const send = vi.fn<RpcClient['sendRequest']>().mockResolvedValue({
      id: '1',
      ok: false,
      error: { code: 'runtime_source_mismatch', message },
      _meta: { runtimeId: 'fixture-runtime' }
    })
    const { launchWith, reportCreateFailure } = chatLaunchHarness(send)
    await expect(launchWith(quickCommand.options)).resolves.toBe(true)
    expect(reportCreateFailure).toHaveBeenCalledWith(message)
    expect(send).toHaveBeenCalledOnce()
  })
})
