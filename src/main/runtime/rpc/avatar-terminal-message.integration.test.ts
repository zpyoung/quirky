import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AgentTargetSchema } from '../../../shared/avatar/avatar-agent-contract'
import { withAvatarAgentList } from '../../avatar/avatar-agent-list'
import { createGateHarness, SESSION_ID, userTurn } from '../../avatar/avatar-gate.test-fixture'
import { buildAgentPromptPasteBytes } from '../../../shared/agent-prompt-injection'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status-types'
import { makePaneKey } from '../../../shared/stable-pane-id'
import { findAvatarVerb } from '../../../shared/avatar/avatar-verbs'
import { AvatarAgentMessenger } from '../../avatar/avatar-agent-message'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from '../../avatar/avatar-rpc-port'
import { createAgentPromptSubmissionRuntime } from '../agent-prompt-submission-runtime-test-fixture'
import { RpcDispatcher } from './dispatcher'
import { TERMINAL_METHODS } from './methods/terminal'
import { WORKTREE_CATALOG_METHODS } from './methods/worktree-catalog-methods'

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
  onWrite: Parameters<typeof createAgentPromptSubmissionRuntime>[0],
  hookRows: AgentStatusIpcPayload[] = []
) {
  const terminal = await createAgentPromptSubmissionRuntime(
    onWrite,
    'codex',
    undefined,
    () => hookRows
  )
  terminal.runtime.onPtyData('pty-prompt', '\x1b]0;Codex idle\x07', Date.now())
  const dispatcher = new RpcDispatcher({
    runtime: terminal.runtime,
    methods: [...TERMINAL_METHODS, ...WORKTREE_CATALOG_METHODS]
  })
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
  const rpc = withAvatarAgentList({ call, isPairedHost: () => false, pairedHostIds: () => [] })
  const noteTerminalWrite = vi.fn()
  const messenger = new AvatarAgentMessenger({
    rpc,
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
    rpc,
    noteTerminalWrite,
    interrupt: async () => {
      const verb = findAvatarVerb('agent.interrupt')
      if (verb?.binding !== 'rpc') {
        throw new Error('agent.interrupt must be an RPC verb')
      }
      const prepared = verb.prepare(
        { target: { kind: 'terminal', handle: terminal.handle } },
        AVATAR_LOCAL_HOST_ID
      )
      if (!prepared.ok) {
        throw prepared.error
      }
      return call(AVATAR_LOCAL_HOST_ID, prepared.call.method, prepared.call.params)
    },
    send: (handle = terminal.handle) =>
      messenger.send(AVATAR_LOCAL_HOST_ID, { kind: 'terminal', handle }, TEXT)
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

  it.each(['waiting', 'done'] as const)(
    'lists, reads and answers the same existing Codex whose hook is %s',
    async (state) => {
      vi.useFakeTimers()
      const hookRows: AgentStatusIpcPayload[] = []
      const terminal = await terminalMessenger((runtime, data) => {
        const current = hookRows[0]
        if (data === '\r' && current) {
          hookRows[0] = {
            ...current,
            state: 'working',
            toolName: undefined,
            interactivePrompt: undefined,
            receivedAt: Date.now(),
            stateStartedAt: Date.now()
          }
          runtime.onPtyData('pty-prompt', '\x1b]0;Codex working\x07', Date.now())
          runtime.onPtyData('pty-prompt', 'I will use the full slot.\r\n', Date.now())
        }
      }, hookRows)
      const showing = terminal.runtime.showTerminal(terminal.handle)
      await vi.runAllTimersAsync()
      const { tabId, leafId } = await showing
      const pane = makePaneKey(tabId, leafId)
      hookRows.push({
        paneKey: pane,
        terminalHandle: terminal.handle,
        worktreeId: 'repo-1::/tmp/worktree-a',
        connectionId: null,
        agentType: 'codex',
        state,
        prompt: 'Let me sell a tower',
        lastAssistantMessage: 'Which sale rule would you like between waves?',
        ...(state === 'waiting'
          ? {
              toolName: 'request_user_input_async',
              interactivePrompt: JSON.stringify({
                questions: [{ title: 'Which sale rule would you like between waves?' }]
              })
            }
          : {}),
        receivedAt: Date.now(),
        stateStartedAt: Date.now()
      })
      terminal.runtime.onPtyData(
        'pty-prompt',
        `\x1b]0;Codex ${state === 'waiting' ? 'working' : 'idle'}\x07`,
        Date.now()
      )
      terminal.runtime.onPtyData(
        'pty-prompt',
        'Which sale rule would you like between waves?\r\n',
        Date.now()
      )
      const harness = createGateHarness(userTurn(TEXT))
      harness.gate.deps.rpc = terminal.rpc
      harness.agent.presence = { focused: true, lastPersonInputAt: Date.now() }
      try {
        const listing = await harness.gate.invoke(SESSION_ID, { verb: 'agent.list', args: {} })
        const { agents } = z
          .object({
            agents: z.array(
              z.object({
                state: z.string(),
                terminalHandle: z.string(),
                target: AgentTargetSchema,
                lastAssistantMessage: z.string()
              })
            )
          })
          .parse(listing.result)
        expect(agents).toHaveLength(1)
        const agent = agents[0]
        if (!agent) {
          throw new Error('the existing Codex is not listed')
        }
        expect(agent).toMatchObject({
          state,
          terminalHandle: terminal.handle,
          target: { kind: 'terminal', handle: terminal.handle },
          lastAssistantMessage: 'Which sale rule would you like between waves?'
        })
        const reading = harness.gate.invoke(SESSION_ID, {
          verb: 'agent.read',
          args: { target: agent.target }
        })
        await vi.runAllTimersAsync()
        expect(JSON.stringify(await reading)).toContain('Which sale rule would you like')

        const delivery = harness.gate.invoke(SESSION_ID, {
          verb: 'agent.message',
          args: { target: agent.target, text: TEXT }
        })
        await vi.runAllTimersAsync()
        await expect(delivery).resolves.toMatchObject({ result: { sent: true } })

        expect(harness.floor.holds).toEqual([])
        expect(terminal.writes).toEqual([buildAgentPromptPasteBytes(PROMPT), '\r'])
        expect(terminal.call.mock.calls.map(([, method]) => method)).toEqual([
          'worktree.ps',
          'terminal.read',
          'terminal.send'
        ])
        expect(hookRows[0]?.state).toBe('working')
      } finally {
        harness.stores.database.close()
      }
    }
  )

  it.each(['working', 'waiting for permission'])(
    'delivers an interrupt while the agent is %s without typing a message or Enter',
    async (status) => {
      const terminal = await terminalMessenger(() => undefined)
      terminal.runtime.onPtyData('pty-prompt', `\x1b]0;Codex ${status}\x07`, Date.now())

      await expect(terminal.interrupt()).resolves.toMatchObject({
        send: { accepted: true, bytesWritten: 1 }
      })

      expect(terminal.writes).toEqual(['\x03'])
    }
  )

  it.each([{ enter: true }, { text: 'approve this' }])(
    'does not let an interrupt also answer a permission prompt: %j',
    async (extra) => {
      const terminal = await terminalMessenger(() => undefined)
      terminal.runtime.onPtyData(
        'pty-prompt',
        '\x1b]0;Codex waiting for permission\x07',
        Date.now()
      )

      await expect(
        terminal.call(AVATAR_LOCAL_HOST_ID, 'terminal.send', {
          terminal: terminal.handle,
          requireAgentStatus: 'sendable',
          interrupt: true,
          ...extra
        })
      ).resolves.toMatchObject({ send: { accepted: false } })
      expect(terminal.writes).toEqual([])
    }
  )

  it('does not interrupt a shell after the agent has exited', async () => {
    vi.useFakeTimers()
    const terminal = await terminalMessenger(() => undefined)
    vi.spyOn(terminal.runtime, 'getTerminalAgentStatus').mockResolvedValue({
      handle: terminal.handle,
      isRunningAgent: false,
      status: null
    })
    const interrupt = terminal.interrupt()

    await vi.runAllTimersAsync()

    await expect(interrupt).resolves.toMatchObject({
      send: { accepted: false, refusedReason: 'no-agent' }
    })
    expect(terminal.writes).toEqual([])
  })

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
