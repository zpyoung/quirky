import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { avatarTerminalWriteLog } from '../../avatar/avatar-agent-presence'
import { AvatarDatabase } from '../../avatar/avatar-database'
import { AvatarHold, setAvatarHold } from '../../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../../avatar/avatar-hold-persistence'
import { createAvatarStores } from '../../avatar/avatar-stores'
import { TerminalRunFactsRegister } from '../terminal-run-facts'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import type { RpcRequest } from './core'
import { RpcDispatcher } from './dispatcher'
import { TERMINAL_METHODS } from './methods/terminal'
import { sendTerminalInput } from './methods/terminal/terminal-send-method'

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

  it.each(['lease-holder', 'other-device'])(
    'attributes guarded input to the avatar only for %s',
    async (deviceId) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(10_000)
      const { database, inbox } = createAvatarStores(new AvatarDatabase(':memory:'))
      const hold = new AvatarHold({
        hostId: 'local',
        persistence: createInboxStoreHoldPersistence(inbox),
        deliver: async () => true,
        hasReceipt: () => false,
        setTimer: () => () => undefined
      })
      setAvatarHold(hold)
      try {
        hold.setPresence({
          avatarHostId: 'desk',
          holderDeviceId: 'lease-holder',
          expiresAt: 20_000
        })
        const ptyId = `pty-${deviceId}`
        const terminalRunFacts = new TerminalRunFactsRegister()
        terminalRunFacts.recordInput(ptyId, 'driving', 'earlier user input', 7000)
        const runtime = stubRuntime({
          terminalRunFacts,
          resolveLiveLeafForHandle: vi.fn().mockReturnValue({ ptyId }),
          getDriver: vi.fn().mockReturnValue({ kind: 'desktop' }),
          getTerminalAgentStatus: vi.fn().mockResolvedValue({
            handle: 'terminal-1',
            isRunningAgent: true,
            status: 'working'
          }),
          sendTerminal: vi.fn().mockImplementation(async (_handle, _action, options) => {
            await options.beforeWrite?.(ptyId)
            options.reserveWrite?.(ptyId)
            terminalRunFacts.recordInput(ptyId, 'driving', '\r')
            return { handle: 'terminal-1', accepted: true, bytesWritten: 1 }
          })
        })

        const { send } = await sendTerminalInput(
          {
            terminal: 'terminal-1',
            enter: true,
            requireAgentStatus: 'sendable',
            avatarWrite: true
          },
          { runtime, caller: { kind: 'paired-device', deviceId }, clientKind: 'runtime' }
        )

        expect(send.accepted).toBe(true)
        expect(
          avatarTerminalWriteLog().personInputAt(ptyId, terminalRunFacts.readLastInputAt(ptyId))
        ).toBe(deviceId === 'lease-holder' ? 7000 : 10_000)
      } finally {
        setAvatarHold(null)
        hold.dispose()
        database.close()
      }
    }
  )
})
