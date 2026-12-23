import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAgentPromptPasteBytes } from '../../../shared/agent-prompt-injection'
import { AvatarAgentMessenger } from '../../avatar/avatar-agent-message'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from '../../avatar/avatar-rpc-port'
import { createAgentPromptSubmissionRuntime } from '../agent-prompt-submission-runtime-test-fixture'
import { RpcDispatcher } from './dispatcher'
import { TERMINAL_METHODS } from './methods/terminal'

vi.mock('../../git/worktree', () => {
  const worktrees = [
    {
      path: '/tmp/worktree-a',
      head: 'abc',
      branch: 'feature/avatar-terminal-message',
      isBare: false,
      isMainWorktree: false
    }
  ]
  return {
    listWorktrees: vi.fn().mockResolvedValue(worktrees),
    listWorktreesStrict: vi.fn().mockResolvedValue(worktrees)
  }
})

const TEXT = 'No new accounts.\nUse the existing search service, or stop and tell me.'
const PROMPT = `From your avatar:\n${TEXT}`

async function terminalMessenger(
  onWrite: Parameters<typeof createAgentPromptSubmissionRuntime>[0]
) {
  const terminal = await createAgentPromptSubmissionRuntime(onWrite, 'codex')
  terminal.runtime.onPtyData('pty-prompt', '\x1b]0;Codex idle\x07', Date.now())
  const dispatcher = new RpcDispatcher({ runtime: terminal.runtime, methods: TERMINAL_METHODS })
  const call = vi.fn(async (_hostId: string, method: string, params: unknown) => {
    const response = await dispatcher.dispatch({
      id: 'avatar-message',
      authToken: '',
      method,
      params
    })
    if (!response.ok) {
      throw new AvatarRpcCallError(response.error.code, response.error.message)
    }
    return response.result
  })
  const noteTerminalWrite = vi.fn()
  const messenger = new AvatarAgentMessenger({
    rpc: { call, isPairedHost: () => false, pairedHostIds: () => [] },
    agent: {
      presence: async () => ({ focused: false, lastPersonInputAt: null }),
      sendChat: async () => undefined,
      noteTerminalWrite
    },
    now: () => Date.now()
  })
  return {
    ...terminal,
    call,
    noteTerminalWrite,
    send: () =>
      messenger.send(AVATAR_LOCAL_HOST_ID, { kind: 'terminal', handle: terminal.handle }, TEXT)
  }
}

describe('avatar terminal message delivery', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(['desktop', 'mobile'] as const)(
    'pastes and verifies the whole answer while the %s owns the terminal',
    async (driver) => {
      vi.useFakeTimers()
      const terminal = await terminalMessenger((runtime, data) => {
        if (data === '\r') {
          setTimeout(() => {
            runtime.onPtyData('pty-prompt', '\x1b]0;Codex working\x07', Date.now())
          }, 100)
        }
      })
      vi.spyOn(terminal.runtime, 'getDriver').mockReturnValue(
        driver === 'mobile' ? { kind: 'mobile', clientId: 'phone-1' } : { kind: 'desktop' }
      )
      let delivered = false
      const delivery = terminal.send().then(() => {
        delivered = true
      })

      await vi.advanceTimersByTimeAsync(0)

      expect(terminal.writes).toEqual([buildAgentPromptPasteBytes(PROMPT)])
      expect(delivered).toBe(false)
      expect(terminal.noteTerminalWrite).toHaveBeenCalledWith(terminal.handle, expect.any(Number))

      await vi.runAllTimersAsync()
      await delivery

      expect(delivered).toBe(true)
      expect(terminal.writes).toEqual([buildAgentPromptPasteBytes(PROMPT), '\r'])
      expect(terminal.call).toHaveBeenCalledTimes(1)
    }
  )

  it('does not claim delivery or resend when Codex only redraws the unsubmitted answer', async () => {
    vi.useFakeTimers()
    const terminal = await terminalMessenger((runtime) => {
      runtime.onPtyData('pty-prompt', '\x1b[2J\x1b[H› answer still in composer', Date.now())
    })
    const refused = expect(terminal.send()).rejects.toMatchObject({
      code: 'avatar_state_changed',
      message: expect.stringContaining("hasn't confirmed submission")
    })

    await vi.runAllTimersAsync()
    await refused

    expect(terminal.writes).toEqual([buildAgentPromptPasteBytes(PROMPT), '\r'])
    expect(terminal.call).toHaveBeenCalledTimes(1)
  })

  it('does not press Enter if permission becomes necessary after pasting', async () => {
    vi.useFakeTimers()
    const terminal = await terminalMessenger((runtime) => {
      runtime.onPtyData('pty-prompt', '\x1b]0;Codex waiting for permission\x07', Date.now())
    })
    const refused = expect(terminal.send()).rejects.toMatchObject({
      code: 'avatar_state_changed',
      message: expect.stringContaining('inspect the terminal before retrying')
    })

    await vi.runAllTimersAsync()
    await refused

    expect(terminal.writes).toEqual([buildAgentPromptPasteBytes(PROMPT)])
    expect(terminal.call).toHaveBeenCalledTimes(1)
  })

  it('writes nothing when the target no longer has an agent', async () => {
    vi.useFakeTimers()
    const terminal = await terminalMessenger(() => undefined)
    vi.spyOn(terminal.runtime, 'getTerminalAgentStatus').mockResolvedValue({
      handle: terminal.handle,
      isRunningAgent: false,
      status: null
    })
    const refused = expect(terminal.send()).rejects.toMatchObject({ code: 'avatar_state_changed' })

    await vi.runAllTimersAsync()
    await refused

    expect(terminal.writes).toEqual([])
    expect(terminal.call).toHaveBeenCalledTimes(1)
  })
})
