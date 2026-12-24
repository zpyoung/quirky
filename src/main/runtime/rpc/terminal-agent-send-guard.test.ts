import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import type { RpcRequest } from './core'
import { RpcDispatcher } from './dispatcher'
import { TERMINAL_METHODS } from './methods/terminal'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status-types'
import { presentTerminalProseQuestion } from '../../../shared/agent-prose-question'
import {
  selectFreshAgentRowForMobileTab,
  selectFreshExplicitAgentStatus
} from '../runtime-hook-agent-row-selection'
import { hookRowAgentPhase } from '../../../shared/agent-transitions'
import { permissionWaitOfRow } from '../../needs-you/sources/permission'

function stubRuntime(overrides: Partial<QuirkyRuntimeService>): QuirkyRuntimeService {
  return {
    getRuntimeId: () => 'test-runtime',
    ...overrides
  } as QuirkyRuntimeService
}

function guardedSendRequest(): RpcRequest {
  return {
    id: 'req-1',
    authToken: 'tok',
    method: 'terminal.send',
    params: {
      terminal: 'terminal-1',
      enter: true,
      requireAgentStatus: 'sendable',
      client: { id: 'desktop-1', type: 'desktop' }
    }
  }
}

describe('terminal agent send guard', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each<{
    name: string
    change: Partial<AgentStatusIpcPayload>
    accepted: boolean
  }>([
    { name: 'a finished prose question', change: {}, accepted: true },
    { name: 'a tool prompt', change: { toolName: 'Bash' }, accepted: false },
    {
      name: 'a trust prompt',
      change: { interactivePrompt: '{"approval":{"tool":"Trust folder"}}' },
      accepted: false
    },
    { name: 'an unfinished turn', change: { mainAgent: undefined }, accepted: false }
  ])('guards a reply to $name using the presented hook row', async ({ change, accepted }) => {
    const now = Date.now()
    const question = 'Do I have your go-ahead to build WRK-23?'
    const row: AgentStatusIpcPayload = {
      ...presentTerminalProseQuestion(
        { state: 'done', agentType: 'codex', prompt: 'Rename', lastAssistantMessage: question },
        now
      ),
      paneKey: 'pane-1',
      terminalHandle: 'terminal-1',
      connectionId: null,
      receivedAt: now,
      stateStartedAt: now,
      ...change
    }
    expect(row.state).toBe('waiting')
    const getTerminalAgentStatus = vi.fn(async () => {
      const selected = selectFreshExplicitAgentStatus({
        handle: 'terminal-1',
        paneKey: row.paneKey,
        hookRows: [row]
      })
      return {
        handle: 'terminal-1',
        isRunningAgent: selected !== null,
        status: selected?.status ?? null
      }
    })
    const write = vi.fn()
    const runtime = stubRuntime({
      resolveLiveLeafForHandle: vi.fn().mockReturnValue({ ptyId: 'pty-1' }),
      getDriver: vi.fn().mockReturnValue({ kind: 'desktop' }),
      getTerminalAgentStatus,
      sendTerminalAgentPrompt: async (_handle, _text, options) => {
        await options?.beforeWrite?.('pty-1')
        write()
        return { handle: 'terminal-1', accepted: true, bytesWritten: 1 }
      }
    })
    const request = guardedSendRequest()
    const response = await new RpcDispatcher({ runtime, methods: TERMINAL_METHODS }).dispatch({
      ...request,
      params: {
        terminal: 'terminal-1',
        text: 'Yes, go ahead.',
        enter: true,
        agentPrompt: true,
        requireAgentStatus: 'sendable'
      }
    })

    expect(response).toMatchObject({ ok: true, result: { send: { accepted } } })
    if (accepted) {
      expect(write).toHaveBeenCalledOnce()
      expect(getTerminalAgentStatus).toHaveBeenCalledTimes(2)
      expect(await getTerminalAgentStatus()).toMatchObject({ status: 'idle' })
      expect(hookRowAgentPhase(row)).toBe('needs-you')
      expect(permissionWaitOfRow(row)).toMatchObject({ title: question, context: question })
      expect(
        selectFreshAgentRowForMobileTab({
          paneKey: row.paneKey,
          terminalHandle: 'terminal-1',
          hookRows: [row]
        })
      ).toMatchObject({ payload: { state: 'waiting', mainAgent: { state: 'done' } } })
    } else {
      expect(response).toMatchObject({ result: { send: { refusedReason: 'permission' } } })
      expect(write).not.toHaveBeenCalled()
    }
  })

  it('rechecks a transient no-agent result before refusing a guarded send', async () => {
    vi.useFakeTimers()
    const getTerminalAgentStatus = vi
      .fn()
      .mockResolvedValueOnce({ handle: 'terminal-1', isRunningAgent: false, status: null })
      .mockResolvedValue({ handle: 'terminal-1', isRunningAgent: true, status: 'working' })
    const runtime = stubRuntime({
      resolveLiveLeafForHandle: vi.fn().mockReturnValue({ ptyId: 'pty-1' }),
      getDriver: vi.fn().mockReturnValue({ kind: 'desktop' }),
      getTerminalAgentStatus,
      sendTerminal: vi.fn().mockResolvedValue({
        handle: 'terminal-1',
        accepted: true,
        bytesWritten: 1
      })
    })
    const responsePromise = new RpcDispatcher({ runtime, methods: TERMINAL_METHODS }).dispatch(
      guardedSendRequest()
    )

    await vi.advanceTimersByTimeAsync(150)

    await expect(responsePromise).resolves.toMatchObject({
      ok: true,
      result: { send: { accepted: true, bytesWritten: 1 } }
    })
    expect(getTerminalAgentStatus).toHaveBeenCalledTimes(2)
  })

  it('rechecks a transient no-agent result immediately before the PTY write', async () => {
    vi.useFakeTimers()
    const getTerminalAgentStatus = vi
      .fn()
      .mockResolvedValueOnce({ handle: 'terminal-1', isRunningAgent: true, status: 'working' })
      .mockResolvedValueOnce({ handle: 'terminal-1', isRunningAgent: false, status: null })
      .mockResolvedValue({ handle: 'terminal-1', isRunningAgent: true, status: 'working' })
    const write = vi.fn()
    const runtime = stubRuntime({
      resolveLiveLeafForHandle: vi.fn().mockReturnValue({ ptyId: 'pty-1' }),
      getDriver: vi.fn().mockReturnValue({ kind: 'desktop' }),
      getTerminalAgentStatus,
      sendTerminal: vi.fn().mockImplementation(async (_handle, _action, options) => {
        await options.beforeWrite('pty-1')
        write()
        return { handle: 'terminal-1', accepted: true, bytesWritten: 1 }
      })
    })
    const responsePromise = new RpcDispatcher({ runtime, methods: TERMINAL_METHODS }).dispatch(
      guardedSendRequest()
    )

    await vi.advanceTimersByTimeAsync(150)

    await expect(responsePromise).resolves.toMatchObject({
      ok: true,
      result: { send: { accepted: true, bytesWritten: 1 } }
    })
    expect(getTerminalAgentStatus).toHaveBeenCalledTimes(3)
    expect(write).toHaveBeenCalledOnce()
  })

  it('still refuses after the bounded recheck window without positive evidence', async () => {
    vi.useFakeTimers()
    const getTerminalAgentStatus = vi.fn().mockResolvedValue({
      handle: 'terminal-1',
      isRunningAgent: false,
      status: null
    })
    const sendTerminal = vi.fn()
    const runtime = stubRuntime({
      resolveLiveLeafForHandle: vi.fn().mockReturnValue({ ptyId: 'pty-1' }),
      getDriver: vi.fn().mockReturnValue({ kind: 'desktop' }),
      getTerminalAgentStatus,
      sendTerminal
    })
    const responsePromise = new RpcDispatcher({ runtime, methods: TERMINAL_METHODS }).dispatch(
      guardedSendRequest()
    )

    await vi.advanceTimersByTimeAsync(1_050)

    await expect(responsePromise).resolves.toMatchObject({
      ok: true,
      result: {
        send: {
          accepted: false,
          bytesWritten: 0,
          refusedReason: 'no-agent'
        }
      }
    })
    expect(getTerminalAgentStatus).toHaveBeenCalledTimes(8)
    expect(sendTerminal).not.toHaveBeenCalled()
  })
})
