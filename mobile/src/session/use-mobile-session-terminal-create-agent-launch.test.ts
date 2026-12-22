import {
  AGENT_LAUNCH_PLACEMENT_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-launch-runtime-capability'
import { describe, expect, it, vi } from 'vitest'
import type {
  AgentLaunchOutcome,
  AgentLaunchPromptReceipt
} from '../../../src/shared/agent-launch-intent'
import { parsePaneKey } from '../../../src/shared/stable-pane-id'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcResponse } from '../transport/types'
import {
  AGENT_LAUNCH_RESERVATION_TAKEN_MESSAGE,
  AGENT_LAUNCH_UNCONFIRMED_MESSAGE
} from './mobile-existing-agent-launch'
import type { MobileSessionTab } from './mobile-session-route-types'
import {
  LAUNCHED_SELECTION_SNAPSHOT_BUDGET,
  resolveLaunchedSelection,
  type PendingSessionSelection
} from './pending-session-selection'
import { NOTES_UNCONFIRMED_MESSAGE, PROMPT_UNCONFIRMED_MESSAGE } from './new-tab-agent-host-launch'
import { AGENT_PROMPT_NOT_SENT_MESSAGE } from './pr-ai-triage-launch'
import { createTerminal, terminalCreateScope } from './session-terminal-create.test-fixture'
import { releaseTerminalCreateLock } from './terminal-create-lock'

vi.mock('../platform/haptics', () => ({ triggerSuccess: vi.fn(), triggerError: vi.fn() }))
const { triggerError } = await import('../platform/haptics')

const LAUNCH_CAPABILITIES = [
  'agent.launch.v2',
  'agent.launch.replay.v1',
  'agent.launch.replay-required.v1'
]
const RECEIPT = { mode: 'terminal', preferred: 'terminal', reason: 'user_default', detail: 'd' }

function launchReply(outcome: AgentLaunchOutcome, prompt?: AgentLaunchPromptReceipt): RpcResponse {
  return rpcOk({
    outcome,
    worktreeId: 'workspace-1',
    receipt: RECEIPT,
    ...(prompt ? { prompt } : {})
  })
}

const TERMINAL_STARTED = launchReply({ kind: 'terminal', handle: 'term_7' })
const PROMPT_HANDED = launchReply(
  { kind: 'terminal', handle: 'term_7' },
  { delivery: 'submit', outcome: 'handed-to-terminal' }
)
const PROMPT_DROPPED = launchReply(
  { kind: 'terminal', handle: 'term_7' },
  { delivery: 'submit', outcome: 'not-delivered' }
)
const PLAIN_TERMINAL_CREATED = rpcOk({
  tab: { type: 'terminal', id: 'tab-9', terminal: 'term_9', isActive: true }
})

function refusal(code: string, message = code): RpcResponse {
  return rpcFail(message, code)
}

type Answer = (method: string, params: unknown) => Promise<RpcResponse>

function launchScope(reply: RpcResponse | Answer, hostCapabilities = LAUNCH_CAPABILITIES) {
  const answer: Answer = typeof reply === 'function' ? reply : async () => reply
  return terminalCreateScope(rpcTestClient(answer), hostCapabilities)
}

type LaunchScope = ReturnType<typeof launchScope>

function methods(state: LaunchScope): string[] {
  return state.client.sendRequest.mock.calls.map(([method]) => method)
}

function launchParams(state: LaunchScope): unknown {
  return state.client.sendRequest.mock.calls.find(
    ([method]) => method === 'agent.launchReplay'
  )?.[1]
}

/** The reservation a launch sent: its pane halves and session id. */
function sentReservation(params: unknown): { tabId: string; leafId: string; sessionId?: string } {
  const sent = params !== null && typeof params === 'object' ? params : {}
  const pane =
    'paneKey' in sent && typeof sent.paneKey === 'string' ? parsePaneKey(sent.paneKey) : null
  if (!pane) {
    throw new Error('launch sent no pane key')
  }
  const sessionId =
    'sessionId' in sent && typeof sent.sessionId === 'string' ? sent.sessionId : undefined
  return { tabId: pane.tabId, leafId: pane.leafId, ...(sessionId ? { sessionId } : {}) }
}

/** The terminal tab the host lists for a reserved pane. */
function reservedTab(params: unknown, terminal: string): MobileSessionTab {
  const { tabId, leafId } = sentReservation(params)
  return {
    type: 'terminal',
    id: `${tabId}::${leafId}`,
    parentTabId: tabId,
    leafId,
    title: 'Aider',
    terminal,
    isActive: false
  }
}

function awaitingReply(surface: Record<string, unknown>): unknown {
  return expect.objectContaining({
    kind: 'launched',
    surface: expect.objectContaining(surface),
    snapshotsLeft: LAUNCHED_SELECTION_SNAPSHOT_BUDGET
  })
}

describe('the + menu', () => {
  it('asks the host to start the agent and waits for its terminal by handle', async () => {
    const state = launchScope(TERMINAL_STARTED)

    await createTerminal(state, 'claude')

    expect(methods(state)).toEqual(['agent.launchReplay'])
    expect(launchParams(state)).toMatchObject({
      agent: 'claude',
      target: { kind: 'existing', worktree: 'id:workspace-1' }
    })
    expect(launchParams(state)).not.toHaveProperty('prompt')
    expect(launchParams(state)).not.toHaveProperty('launchSource')
    expect(state.pendingSelectionRef.current).toEqual(awaitingReply({ handle: 'term_7' }))
    // Read at once: the host published the tab before replying.
    expect(state.fetchSessionTabs).toHaveBeenCalledTimes(1)
    expect(state.scheduleDelayedAction).not.toHaveBeenCalled()
  })

  it('asks a host that places tabs to put the new one after the tab the user is on', async () => {
    const state = launchScope(TERMINAL_STARTED, [
      ...LAUNCH_CAPABILITIES,
      AGENT_LAUNCH_PLACEMENT_RUNTIME_CAPABILITY
    ])
    state.sessionTabsRef.current = [
      {
        type: 'terminal',
        id: 'existing-tab',
        parentTabId: 'host-tab-1',
        leafId: 'leaf-1',
        title: 'Terminal',
        terminal: 'term_1',
        isActive: true
      }
    ]

    await createTerminal(state, 'claude')

    // A terminal pane is listed under its parent tab; that is the id the host places by.
    expect(launchParams(state)).toMatchObject({ placement: { afterTabId: 'host-tab-1' } })
  })

  it('sends no placement to a host that would not read it', async () => {
    const state = launchScope(TERMINAL_STARTED)

    await createTerminal(state, 'claude')

    expect(launchParams(state)).not.toHaveProperty('placement')
  })

  it('waits for a chat by its session id, not a predicted tab id', async () => {
    const state = launchScope(
      launchReply({ kind: 'structured', sessionId: 'claude_s1', handle: 'h' })
    )

    await createTerminal(state, 'claude')

    expect(state.pendingSelectionRef.current).toEqual(awaitingReply({ sessionId: 'claude_s1' }))
    expect(state.setActiveSessionTabId).not.toHaveBeenCalled()
  })

  it('names the pane and chat it will create, and resends the same ids on a replay', async () => {
    const state = launchScope(TERMINAL_STARTED)
    state.client.sendRequest.mockRejectedValueOnce(
      markRpcDeliveryUnknown(new Error('response lost'))
    )

    await createTerminal(state, 'claude')

    const sends = state.client.sendRequest.mock.calls.filter(
      ([method]) => method === 'agent.launchReplay'
    )
    expect(sends).toHaveLength(2)
    expect(sends[1]![1]).toEqual(sends[0]![1])
    const reserved = sentReservation(sends[0]![1])
    expect(reserved.tabId).not.toContain(':')
    expect(reserved.sessionId).toMatch(/^claude_[A-Za-z0-9_]+$/)
    expect(state.pendingSelectionRef.current).toEqual(
      awaitingReply({
        pane: { tabId: reserved.tabId, leafId: reserved.leafId },
        sessionId: reserved.sessionId,
        handle: 'term_7'
      })
    )
  })

  it('reserves a new pane for every tap', async () => {
    const state = launchScope(TERMINAL_STARTED)

    await createTerminal(state, 'aider')
    await createTerminal(state, 'aider')

    const [first, second] = state.client.sendRequest.mock.calls.map(([, params]) => params)
    expect(sentReservation(first).tabId).not.toBe(sentReservation(second).tabId)
    // The host picks the surface, so every launch names a chat; a terminal launch ignores it.
    expect(sentReservation(first).sessionId).toMatch(/^aider_[A-Za-z0-9_]+$/)
    expect(sentReservation(first).sessionId).not.toBe(sentReservation(second).sessionId)
  })

  it('confirms a Grok chat by its reserved session once listed, even when the reply is lost', async () => {
    const state = launchScope(async (_method, params) => {
      const { sessionId } = sentReservation(params)
      // The host lists the chat it created, then the answer never arrives.
      state.sessionTabsRef.current = [
        {
          type: 'agent-session',
          id: 'grok-chat-tab',
          title: 'Grok',
          sessionId: sessionId ?? 'unreserved',
          agent: 'grok',
          isActive: false
        }
      ]
      throw markRpcDeliveryUnknown(new Error('response lost'))
    })

    await createTerminal(state, 'grok', { agentPrompt: 'run the tests' })

    expect(state.showToast).toHaveBeenCalledExactlyOnceWith(PROMPT_UNCONFIRMED_MESSAGE, 2400)
    expect(state.setCreateError).not.toHaveBeenCalledWith(AGENT_LAUNCH_UNCONFIRMED_MESSAGE)
  })

  it("lands by the reply's ids when an older host ignored the reservation", async () => {
    const state = launchScope(launchReply({ kind: 'terminal', handle: 'term_host' }))

    await createTerminal(state, 'aider')

    const hostMinted: MobileSessionTab = {
      type: 'terminal',
      id: 'host-tab::host-leaf',
      parentTabId: 'host-tab',
      leafId: 'host-leaf',
      title: 'Aider',
      terminal: 'term_host',
      isActive: false
    }
    expect(resolveLaunchedSelection(state.pendingSelectionRef.current, [hostMinted])).toEqual({
      selection: { kind: 'terminal', handle: 'term_host', tabId: 'host-tab::host-leaf' },
      landedTabId: 'host-tab::host-leaf'
    })
  })

  it.each(['agent_launch_pane_already_live', 'agent_launch_session_already_exists'])(
    'says plainly that nothing started when the host refuses the reservation (%s)',
    async (code) => {
      const state = launchScope(refusal(code))

      await createTerminal(state, 'claude')

      expect(state.showToast).toHaveBeenCalledWith(AGENT_LAUNCH_RESERVATION_TAKEN_MESSAGE, 1800)
      expect(state.pendingSelectionRef.current).toBeNull()
      expect(state.creatingTerminalRef.current).toBeNull()
    }
  )

  it('never calls a taken reservation a clean failure after a replay: it may be this launch', async () => {
    const state = launchScope(refusal('agent_launch_pane_already_live'))
    state.client.sendRequest.mockRejectedValueOnce(
      markRpcDeliveryUnknown(new Error('response lost'))
    )

    await createTerminal(state, 'claude')

    expect(state.showToast).toHaveBeenCalledWith(AGENT_LAUNCH_UNCONFIRMED_MESSAGE, 1800)
  })

  it.each([
    [
      "keeps today's path on a host without the launch capabilities",
      [],
      [PLAIN_TERMINAL_CREATED],
      ['session.tabs.createTerminal']
    ],
    [
      "keeps today's path when the host refuses the first send as unsupported",
      LAUNCH_CAPABILITIES,
      [refusal('agent_launch_replay_unsupported', 'no'), PLAIN_TERMINAL_CREATED],
      ['agent.launchReplay', 'session.tabs.createTerminal']
    ]
  ])('%s', async (_name, capabilities, replies, expected) => {
    const state = terminalCreateScope(rpcTestClient(replies), capabilities)

    await createTerminal(state, 'aider')

    expect(methods(state)).toEqual(expected)
  })

  it('says nothing when a user closed the tab the launch opened: the tab going is the answer', async () => {
    const state = launchScope(refusal('agent_launch_tab_closed'))
    vi.mocked(triggerError).mockClear()

    await createTerminal(state, 'claude')

    expect(state.showToast).not.toHaveBeenCalled()
    expect(state.setCreateError).not.toHaveBeenCalledWith(expect.stringMatching(/./))
    expect(triggerError).not.toHaveBeenCalled()
    expect(state.pendingSelectionRef.current).toBeNull()
  })

  it("shows the host's refusal even when the session already has tabs", async () => {
    const state = launchScope(
      refusal('agent_launch_failed', 'Agent claude is disabled. Choose an enabled agent.')
    )

    await createTerminal(state, 'claude')

    expect(methods(state)).toEqual(['agent.launchReplay'])
    expect(state.showToast).toHaveBeenCalledWith(
      'Agent claude is disabled. Choose an enabled agent.',
      1800
    )
    expect(state.pendingSelectionRef.current).toBeNull()
  })

  it('never starts a second agent when the outcome is unknown', async () => {
    const state = launchScope(refusal('agent_session_operation_unknown'))

    await createTerminal(state, 'claude')

    expect(methods(state)).toEqual(['agent.launchReplay'])
    expect(state.showToast).toHaveBeenCalledWith(
      "Couldn't confirm the agent started. Check the workspace before trying again.",
      1800
    )
  })
})

describe('launches that carry a prompt', () => {
  it('sends an agent quick command as the first prompt', async () => {
    const state = launchScope(PROMPT_HANDED)

    await createTerminal(state, 'claude', { agentPrompt: 'run the tests' })

    expect(launchParams(state)).toMatchObject({
      prompt: { text: 'run the tests', delivery: 'submit' },
      launchSource: 'quick_command'
    })
  })

  it('lands on the tab and frees the + lock before a paste-after-start agent replies', async () => {
    let landedBeforeReply: PendingSessionSelection | null = null
    const state = launchScope(async (_method, params) => {
      // The host lists the tab as soon as it exists, then waits for the agent to paste into it.
      const pending = state.pendingSelectionRef.current
      const landed = resolveLaunchedSelection(pending, [reservedTab(params, 'term_7')])
      state.pendingSelectionRef.current = landed.selection
      if (landed.landedTabId && pending?.kind === 'launched') {
        releaseTerminalCreateLock(state, pending.lock)
      }
      landedBeforeReply = state.pendingSelectionRef.current
      expect(state.creatingTerminalRef.current).toBeNull()
      return PROMPT_HANDED
    })

    await createTerminal(state, 'aider', { agentPrompt: 'run the tests' })

    expect(landedBeforeReply).toEqual(
      expect.objectContaining({ kind: 'terminal', handle: 'term_7' })
    )
    // The late reply leaves the landed pick alone.
    expect(state.pendingSelectionRef.current).toBe(landedBeforeReply)
    expect(state.setCreating).toHaveBeenCalledTimes(2)
  })

  it("keeps a second launch's + lock when the first one's reply comes in", async () => {
    const state = launchScope(async () => {
      // The first tab landed and freed the lock; the user started another launch.
      state.creatingTerminalRef.current = 'mobile-create:second'
      return PROMPT_HANDED
    })

    await createTerminal(state, 'aider', { agentPrompt: 'run the tests' })

    expect(state.creatingTerminalRef.current).toBe('mobile-create:second')
    expect(state.setCreating).not.toHaveBeenCalledWith(false)
  })

  it('leaves the user on a tab they picked while the prompt was being delivered', async () => {
    const userPick: PendingSessionSelection = { kind: 'tab', tabId: 'other-tab' }
    const state = launchScope(async () => {
      // The user taps another tab before the host replies.
      state.activeSessionTabIdRef.current = 'other-tab'
      state.pendingSelectionRef.current = userPick
      return PROMPT_HANDED
    })

    await createTerminal(state, 'claude', { agentPrompt: 'run the tests' })

    expect(state.pendingSelectionRef.current).toBe(userPick)
    expect(state.fetchSessionTabs).toHaveBeenCalledOnce()
  })

  it.each([
    [{ initialPrompt: 'the notes' }, NOTES_UNCONFIRMED_MESSAGE],
    [{ agentPrompt: 'run the tests' }, PROMPT_UNCONFIRMED_MESSAGE]
  ])(
    'says only the prompt is in doubt when the reply is lost after the tab landed (%o)',
    async (options, message) => {
      const onPromptSent = vi.fn()
      const state = launchScope(async (_method, params) => {
        // The tab is listed, then the answer never arrives.
        state.sessionTabsRef.current = [reservedTab(params, 'term_7')]
        throw markRpcDeliveryUnknown(new Error('response lost'))
      })

      await createTerminal(state, 'aider', { ...options, onPromptSent })

      expect(state.showToast).toHaveBeenCalledExactlyOnceWith(message, 2400)
      expect(state.setCreateError).not.toHaveBeenCalledWith(AGENT_LAUNCH_UNCONFIRMED_MESSAGE)
      expect(onPromptSent).not.toHaveBeenCalled()
    }
  )

  it('says nothing when a bare launch lost its reply after its tab landed', async () => {
    const state = launchScope(async (_method, params) => {
      state.sessionTabsRef.current = [reservedTab(params, 'term_7')]
      throw markRpcDeliveryUnknown(new Error('response lost'))
    })

    await createTerminal(state, 'aider')

    expect(state.showToast).not.toHaveBeenCalled()
  })

  it('marks review notes sent only when the host delivered them', async () => {
    const state = launchScope(PROMPT_HANDED)
    const onPromptSent = vi.fn()

    await createTerminal(state, 'codex', { initialPrompt: 'the notes', onPromptSent })

    expect(launchParams(state)).toMatchObject({ launchSource: 'diff_notes_send' })
    expect(methods(state)).not.toContain('terminal.send')
    expect(onPromptSent).toHaveBeenCalledOnce()
    expect(state.showToast).toHaveBeenCalledWith('Notes sent')
  })

  it('keeps review notes unsent when the agent started without them', async () => {
    const state = launchScope(PROMPT_DROPPED)
    const onPromptSent = vi.fn()

    await createTerminal(state, 'codex', { initialPrompt: 'the notes', onPromptSent })

    expect(onPromptSent).not.toHaveBeenCalled()
    expect(state.showToast).toHaveBeenCalledWith(
      "The agent started, but the notes weren't sent.",
      2400
    )
  })

  it('says a quick command prompt was not sent', async () => {
    const state = launchScope(PROMPT_DROPPED)

    await createTerminal(state, 'claude', { agentPrompt: 'run the tests' })

    expect(state.showToast).toHaveBeenCalledWith(AGENT_PROMPT_NOT_SENT_MESSAGE, 2400)
  })

  it('leaves shell-command quick commands on a plain terminal', async () => {
    const state = launchScope(PLAIN_TERMINAL_CREATED)

    await createTerminal(state, undefined, {
      startupCommand: 'npm test',
      startupCommandDelivery: 'shell-ready'
    })

    expect(methods(state)).toEqual(['session.tabs.createTerminal'])
  })
})

describe('Chat and agent rows on a host that reads the surface', () => {
  const SURFACE_CAPABILITIES = [...LAUNCH_CAPABILITIES, AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY]

  it('opens an agent row as a terminal and reserves no chat for it', async () => {
    const state = launchScope(TERMINAL_STARTED, SURFACE_CAPABILITIES)

    await createTerminal(state, 'claude')

    expect(launchParams(state)).toMatchObject({ agent: 'claude', surface: 'terminal' })
    expect(launchParams(state)).not.toHaveProperty('sessionId')
  })

  it('starts a composed chat on its engine with the first message and the model picks', async () => {
    const state = launchScope(
      launchReply(
        { kind: 'structured', sessionId: 'claude_s1', handle: 'h' },
        { delivery: 'submit', outcome: 'journaled', messageId: 'm-1' }
      ),
      SURFACE_CAPABILITIES
    )

    const outcome = await createTerminal(state, 'claude', {
      chat: { prompt: 'fix the flaky test', sessionOptions: { model: 'opus', effort: 'high' } }
    })

    expect(launchParams(state)).toMatchObject({
      agent: 'claude',
      surface: 'chat',
      prompt: { text: 'fix the flaky test', delivery: 'submit' },
      sessionOptions: { model: 'opus', effort: 'high' }
    })
    expect(launchParams(state)).not.toHaveProperty('launchSource')
    expect(sentReservation(launchParams(state)).sessionId).toMatch(/^claude_[A-Za-z0-9_]+$/)
    expect(state.pendingSelectionRef.current).toEqual(awaitingReply({ sessionId: 'claude_s1' }))
    expect(outcome).toBe('accepted')
  })

  it("reports the host's refusal of a chat and keeps the composer open", async () => {
    const state = launchScope(refusal('agent_launch_surface_unavailable'), SURFACE_CAPABILITIES)

    const outcome = await createTerminal(state, 'claude', { chat: { prompt: 'hi' } })

    expect(outcome).toBe('reported-failure')
    expect(state.showToast).toHaveBeenCalledWith('agent_launch_surface_unavailable', 1800)
  })

  it.each([
    ['never opens a terminal for a chat when the host cannot take the launch', []],
    ['never asks a host that predates the surface to start a chat', LAUNCH_CAPABILITIES]
  ])('%s', async (_name, capabilities) => {
    const state = launchScope(rpcOk({}), capabilities)

    const outcome = await createTerminal(state, 'claude', { chat: { prompt: 'hi' } })

    expect(state.client.sendRequest).not.toHaveBeenCalled()
    expect(outcome).toBe('unavailable')
  })

  it('reports an unconfirmed chat launch as unknown, so a retry replays it instead of starting again', async () => {
    const state = launchScope(refusal('agent_session_operation_unknown'), SURFACE_CAPABILITIES)

    const outcome = await createTerminal(state, 'claude', { chat: { prompt: 'hi' } })

    expect(methods(state)).toEqual(['agent.launchReplay'])
    expect(outcome).toBe('unknown')
  })
})
