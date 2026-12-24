import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AgentTargetSchema } from '../../../shared/avatar/avatar-agent-contract'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/constants'
import { buildAgentPromptPasteBytes } from '../../../shared/agent-prompt-injection'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status-types'
import { makePaneKey, parsePaneKey } from '../../../shared/stable-pane-id'
import { AGENT_DONE_QUIET_MS } from '../../../shared/agent-transitions'
import {
  AVATAR_BATCH_WINDOW_MS,
  AVATAR_DELIVERY_DEADLINE_MS,
  type InboxBatch
} from '../../../shared/avatar/avatar-types'
import { AgentHookServer } from '../../agent-hooks/server'
import { running } from '../../avatar/avatar-runtime.test-fixture'
import { AvatarHold, setAvatarHold } from '../../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../../avatar/avatar-hold-persistence'
import { AvatarInbox } from '../../avatar/avatar-inbox'
import { NeedsYouLedger, setNeedsYouLedger } from '../../needs-you/needs-you-ledger'
import { findAvatarVerb } from '../../../shared/avatar/avatar-verbs'
import { AvatarAgentMessenger } from '../../avatar/avatar-agent-message'
import { withAvatarAgentList } from '../../avatar/avatar-agent-list'
import {
  createGateHarness,
  REMOTE_HOST,
  SESSION_ID,
  userTurn
} from '../../avatar/avatar-gate.test-fixture'
import { AVATAR_AGENT_CAPABILITY } from '../../../shared/avatar/avatar-capability'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  pendingAvatarChatReport
} from '../../avatar/avatar-chat-follow-up'
import {
  avatarTerminalWriteLog,
  bindAvatarTerminalInputReader
} from '../../avatar/avatar-agent-presence'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from '../../avatar/avatar-rpc-port'
import { createAgentPromptSubmissionRuntime } from '../agent-prompt-submission-runtime-test-fixture'
import { RpcDispatcher } from './dispatcher'
import { TERMINAL_METHODS } from './methods/terminal'
import { WORKTREE_CATALOG_METHODS } from './methods/worktree-catalog-methods'
import { AVATAR_AGENT_METHODS } from './methods/avatar-agent'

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
  hookRows: AgentStatusIpcPayload[] = [],
  workspaceSelector?: string,
  incarnationId?: string
) {
  const terminal = await createAgentPromptSubmissionRuntime(
    onWrite,
    'codex',
    undefined,
    () => hookRows,
    { workspaceSelector, incarnationId }
  )
  terminal.runtime.onPtyData('pty-prompt', '\x1b]0;Codex idle\x07', Date.now())
  const dispatcher = new RpcDispatcher({
    runtime: terminal.runtime,
    methods: [...TERMINAL_METHODS, ...WORKTREE_CATALOG_METHODS, ...AVATAR_AGENT_METHODS]
  })
  const call = vi.fn(async (hostId: string, method: string, params: unknown) => {
    const response = await dispatcher.dispatch(
      {
        id: 'avatar-message',
        authToken: '',
        method,
        params
      },
      hostId === AVATAR_LOCAL_HOST_ID
        ? { caller: { kind: 'avatar', sessionId: 'avatar-session' } }
        : { caller: { kind: 'paired-device', deviceId: 'avatar-host' }, clientKind: 'runtime' }
    )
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
    sendFromPairedHost: (handle = terminal.handle) =>
      dispatcher.dispatch(
        {
          id: 'paired-avatar-message',
          authToken: '',
          method: 'avatarAgent.message',
          params: { terminal: handle, text: TEXT, operationId: 'terminal-message-1' }
        },
        { caller: { kind: 'paired-device', deviceId: 'avatar-host' }, clientKind: 'runtime' }
      ),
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

  it.each(['local', 'paired'] as const)(
    'follows an unshown plugin-folder agent through a directly typed answer and completion (%s)',
    async (route) => {
      vi.useFakeTimers()
      const hooks = new AgentHookServer()
      const hookRows: AgentStatusIpcPayload[] = []
      const detachRows = hooks.subscribeStatusRowMutations(() => {
        hookRows.splice(0, hookRows.length, ...hooks.getStatusSnapshot())
      })
      let paneKey: string | null = null
      let answeringDirectly = false
      function ingest(state: 'working' | 'done' | 'waiting'): void {
        const pane = paneKey === null ? null : parsePaneKey(paneKey)
        if (paneKey === null || pane === null) {
          throw new Error('the unshown terminal must retain its reserved pane identity')
        }
        hooks.ingestRemote(
          {
            paneKey,
            tabId: pane.tabId,
            worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
            source: 'codex',
            hookEventName: state === 'working' ? 'UserPromptSubmit' : 'Stop',
            payload: {
              agentType: 'codex',
              state: state === 'waiting' ? 'done' : state,
              prompt: TEXT,
              ...(state === 'working'
                ? {}
                : {
                    lastAssistantMessage:
                      state === 'waiting'
                        ? 'Which option should I build?'
                        : 'Both PRs merged; digest restarted.'
                  })
            }
          },
          null
        )
      }
      const terminal = await terminalMessenger(
        (runtime, data) => {
          // the stub controller stands in for the host's input-recording write funnel
          if (answeringDirectly) {
            runtime.terminalRunFacts.recordInput('pty-prompt', 'driving', data)
          }
          if (data === '\r') {
            setTimeout(() => {
              ingest('working')
              runtime.onPtyData('pty-prompt', '\x1b]0;Codex working\x07', Date.now())
            }, 100)
          }
        },
        hookRows,
        `id:${FLOATING_TERMINAL_WORKTREE_ID}`,
        'digest-process'
      )
      paneKey = terminal.runtime.getTerminalPaneKey(terminal.handle)
      ingest('done')
      const detachStatus = terminal.runtime.attachAgentStatusStore(hooks)
      const workspaces = await terminal.runtime.getWorktreePs()
      expect(
        workspaces.worktrees.some((row) => row.worktreeId === FLOATING_TERMINAL_WORKTREE_ID)
      ).toBe(false)
      const raw = await terminal.runtime.listTerminals(undefined, 1000)
      const ownRow = raw.terminals.find((row) => row.handle === terminal.handle)
      expect(ownRow).toMatchObject({
        agentIdentity: 'codex',
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID
      })
      expect(ownRow?.quirkySessionId).toBeUndefined()
      const host = route === 'local' ? AVATAR_LOCAL_HOST_ID : REMOTE_HOST
      const harness = createGateHarness(userTurn(`Tell the existing digest workstream: ${TEXT}`))
      harness.agent.now = Date.now()
      harness.gate.deps.rpc = withAvatarAgentList({
        call: (hostId, method, params) =>
          method === 'status.get'
            ? Promise.resolve({ capabilities: [AVATAR_AGENT_CAPABILITY] })
            : terminal.call(hostId, method, params),
        isPairedHost: (hostId) => hostId === REMOTE_HOST,
        pairedHostIds: () => [REMOTE_HOST]
      })
      const listed = (await harness.gate.invoke(SESSION_ID, { verb: 'agent.list', host, args: {} }))
        .result
      const { agents } = z
        .object({
          agents: z.array(
            z.object({
              worktreeId: z.string(),
              quirkySessionId: z.string().optional(),
              target: z.object({ kind: z.literal('terminal'), handle: z.string() })
            })
          )
        })
        .parse(listed)
      const orchestrator = agents.find((row) => row.worktreeId === FLOATING_TERMINAL_WORKTREE_ID)
      expect(orchestrator?.target.handle).toBe(terminal.handle)
      expect(orchestrator?.quirkySessionId).toBeUndefined()
      if (!orchestrator) {
        throw new Error('the plugin-folder agent is not discoverable')
      }
      const delivery = harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        host,
        args: { target: orchestrator.target, text: TEXT }
      })
      await vi.runAllTimersAsync()
      await expect(delivery).resolves.toMatchObject({ result: { sent: true } })
      expect(terminal.writes).toEqual([buildAgentPromptPasteBytes(PROMPT), '\r'])
      const methods = terminal.call.mock.calls.map(([, method]) => method)
      expect(methods).toContain(route === 'local' ? 'terminal.send' : 'avatarAgent.message')
      expect(methods).not.toContain('agent.launch')
      expect(methods).not.toContain('terminal.create')
      expect(terminal.runtime.terminalRunFacts.readLastDrivingInputAt('pty-prompt')).toBeNull()
      const wait = pendingAvatarChatReport(avatarTerminalReportKey(terminal.handle))
      if (wait === null || paneKey === null) {
        throw new Error('the addressed terminal must have an outstanding report wait')
      }
      expect(hooks.getStatusSnapshotForPane(paneKey)[0]?.turnStartedAt).toBeGreaterThanOrEqual(
        wait.requestedAt
      )

      const avatar = await running({ now: () => Date.now() })
      const setTimer = (run: () => void, delayMs: number): (() => void) => {
        const timer = setTimeout(run, delayMs)
        return () => clearTimeout(timer)
      }
      const persistence = createInboxStoreHoldPersistence(avatar.stores.inbox)
      const hold = new AvatarHold({
        hostId: AVATAR_LOCAL_HOST_ID,
        persistence,
        deliver: async () => true,
        hasReceipt: () => false,
        now: () => Date.now(),
        setTimer
      })
      const ledger = new NeedsYouLedger({ hold, persistence, hostId: AVATAR_LOCAL_HOST_ID })
      const woken: InboxBatch[] = []
      const inbox = new AvatarInbox({
        stores: avatar.stores,
        now: () => Date.now(),
        setTimer,
        wake: (batch) => {
          woken.push(batch)
          return avatar.runtime.wake(batch)
        }
      })
      hold.onItem((item) => inbox.add(item))
      hold.setPresence({
        avatarHostId: 'avatar-host',
        expiresAt: Date.now() + AVATAR_DELIVERY_DEADLINE_MS
      })
      setAvatarHold(hold)
      setNeedsYouLedger(ledger)
      try {
        expect(hold.liveLease()).not.toBeNull()
        await vi.advanceTimersByTimeAsync(10)
        ingest('waiting')
        expect(hooks.getStatusSnapshotForPane(paneKey)[0]?.state).toBe('waiting')
        answeringDirectly = true
        const answering = terminal.runtime.sendTerminal(
          terminal.handle,
          { text: 'Use option one', enter: true },
          { inputKind: 'driving' }
        )
        await vi.advanceTimersByTimeAsync(1_000)
        await answering
        expect(
          terminal.runtime.terminalRunFacts.readLastDrivingInputAt('pty-prompt')
        ).not.toBeNull()
        expect(pendingAvatarChatReport(avatarTerminalReportKey(terminal.handle))).toBe(wait)
        expect(woken).toEqual([])
        ingest('done')
        expect(hooks.getStatusSnapshotForPane(paneKey)[0]).toMatchObject({
          state: 'done',
          turnStartedAt: expect.any(Number),
          lastAssistantMessage: 'Both PRs merged; digest restarted.'
        })
        expect(terminal.runtime.agentTransitions.phaseOf(paneKey)).toBe('done')
        await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS)
        expect(pendingAvatarChatReport(avatarTerminalReportKey(terminal.handle))).toBeNull()
        expect(avatar.stores.inbox.listByState(['held', 'resolved'])).toEqual([
          expect.objectContaining({
            kind: 'finished',
            state: 'held',
            informational: false,
            blocked: false,
            source: {
              kind: 'terminal',
              id: terminal.handle,
              worktreeId: FLOATING_TERMINAL_WORKTREE_ID
            },
            originalText: expect.stringContaining('Both PRs merged; digest restarted.')
          })
        ])
        await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
        expect(hold.liveLease()).not.toBeNull()
        expect(woken).toHaveLength(1)
        expect(woken[0]?.items[0]?.originalText).toContain('Both PRs merged; digest restarted.')
        await vi.waitFor(() => expect(avatar.host.sent).toHaveLength(1))
        expect(avatar.host.sent[0]?.text).toContain('Both PRs merged; digest restarted.')
        ingest('done')
        await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
        expect(woken).toHaveLength(1)
        expect(avatar.host.sent).toHaveLength(1)
      } finally {
        detachStatus()
        detachRows()
        setNeedsYouLedger(null)
        setAvatarHold(null)
        inbox.dispose()
        ledger.dispose()
        hold.dispose()
        avatar.runtime.dispose()
        avatar.stores.database.close()
        harness.stores.database.close()
      }
    }
  )

  it('submits a paired avatar message on the execution host and arms its existing report wait', async () => {
    vi.useFakeTimers()
    const terminal = await terminalMessenger((runtime, data) => {
      if (data === '\r') {
        setTimeout(
          () => runtime.onPtyData('pty-prompt', '\x1b]0;Codex working\x07', Date.now()),
          100
        )
      }
    })
    const sending = terminal.sendFromPairedHost()
    await vi.runAllTimersAsync()
    await expect(sending).resolves.toMatchObject({ ok: true, result: { queued: true } })
    expect(terminal.writes).toEqual([buildAgentPromptPasteBytes(PROMPT), '\r'])
    expect(terminal.runtime.terminalRunFacts.readLastDrivingInputAt('pty-prompt')).toBeNull()
    const wait = pendingAvatarChatReport(avatarTerminalReportKey(terminal.handle))
    expect(wait?.messageId).toBe('terminal-message-1')
    if (wait !== null) {
      endAvatarChatReportWait(wait)
    }
  })

  it('keeps delayed paired writes out of person input and never returns the old-schema error after writing', async () => {
    vi.useFakeTimers({ now: Date.UTC(2040, 0, 1) })
    const terminal = await terminalMessenger((runtime, data) => {
      if (data === '\r') {
        setTimeout(
          () => runtime.onPtyData('pty-prompt', '\x1b]0;Codex working\x07', Date.now()),
          100
        )
      }
    })
    const facts = terminal.runtime.terminalRunFacts
    const personAt = Date.now() - 10_000
    facts.recordInput('pty-prompt', 'driving', 'a person typed earlier\r', personAt)
    bindAvatarTerminalInputReader((ptyId) => facts.readLastInputAt(ptyId))
    const readStatus = terminal.runtime.getTerminalAgentStatus.bind(terminal.runtime)
    vi.spyOn(terminal.runtime, 'getTerminalAgentStatus').mockImplementationOnce(async (handle) => {
      await new Promise((resolve) => setTimeout(resolve, 3_000))
      return readStatus(handle)
    })
    try {
      const sending = terminal.sendFromPairedHost()
      await vi.runAllTimersAsync()
      await expect(sending).resolves.toMatchObject({ ok: true })
      expect(facts.readLastDrivingInputAt('pty-prompt')).toBe(personAt)
      expect(
        avatarTerminalWriteLog().personInputAt('pty-prompt', facts.readLastInputAt('pty-prompt'))
      ).toBe(personAt)
      vi.spyOn(terminal.runtime, 'sendTerminalAgentPrompt').mockRejectedValue(
        new Error('invalid_argument')
      )
      await expect(terminal.sendFromPairedHost()).resolves.toMatchObject({
        ok: false,
        error: { code: 'conflict' }
      })
    } finally {
      bindAvatarTerminalInputReader(() => null)
      const wait = pendingAvatarChatReport(avatarTerminalReportKey(terminal.handle))
      if (wait !== null) {
        endAvatarChatReportWait(wait)
      }
    }
  })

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
          'terminal.list',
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
