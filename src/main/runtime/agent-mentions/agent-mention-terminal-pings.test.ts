import { describe, expect, it } from 'vitest'
import type { AgentStatus } from '../../../shared/agent-detection'
import { formatAgentMentionTurn } from '../../../shared/agent-mention-turn-text'
import { TERMINAL_INPUT_TOO_LARGE_ERROR } from '../../../shared/terminal-input'
import {
  AGENT_MENTION_HELD_PING_MAX_ATTEMPTS,
  AGENT_MENTION_TERMINAL_TURN_FALLBACK_MS,
  AgentMentionTerminalPings,
  agentMentionPingPromptOptions,
  type AgentMentionTerminalPane
} from './agent-mention-terminal-pings'
import {
  AgentMentionProcessProbes,
  listAgentMentionTerminalPanes,
  type AgentMentionPaneLeaf
} from './agent-mention-terminal-panes'
import type { AgentMentionTerminalFate } from './agent-mention-terminal-source'

function leaf(
  name: string,
  index: number,
  overrides: Partial<AgentMentionPaneLeaf> = {}
): AgentMentionPaneLeaf {
  return {
    tabId: 'tab-1',
    leafId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    worktreeId: 'repo::/w',
    ptyId: `pty-${name}`,
    connected: true,
    writable: true,
    lastAgentStatus: 'idle',
    lastAgentStatusObservedLive: true,
    ...overrides
  }
}

const settleProbes = () => new Promise((resolve) => setTimeout(resolve, 0))

function harness() {
  const pane: AgentMentionTerminalPane = {
    terminalHandle: 'term_a',
    tabId: 'tab-1',
    leafId: 'leaf-a',
    ptyId: 'pty-a',
    agent: 'claude',
    status: 'idle',
    liveness: 'title',
    name: 'Fix login',
    workspaceId: 'repo::/w'
  }
  const state: {
    pane: AgentMentionTerminalPane | null
    settled: boolean
    running: boolean
    now: number
    failures: ('before-write' | 'after-write')[]
    refusal: string
    calls: number
  } = {
    pane,
    settled: true,
    running: true,
    now: 0,
    failures: [],
    refusal: 'terminal_not_writable',
    calls: 0
  }
  const typed: { terminalHandle: string; text: string; pingId: string | undefined }[] = []
  const logs: { message: string; detail: Record<string, unknown> }[] = []
  const pings = new AgentMentionTerminalPings({
    listPanes: () => (state.pane ? [state.pane] : []),
    isSettledForDelivery: () => state.settled,
    confirmAgentRunning: async () => state.running,
    // mirrors writeTerminalAgentPrompt: beforeWrite fires just ahead of the first pty write
    typePrompt: async ({ terminalHandle, text, options }) => {
      state.calls += 1
      const failure = state.failures.shift()
      if (failure === 'before-write') {
        throw new Error(state.refusal)
      }
      await options.beforeWrite?.(pane.ptyId)
      typed.push({ terminalHandle, text, pingId: options.requestId })
      if (failure === 'after-write') {
        throw new Error(state.refusal)
      }
    },
    now: () => state.now,
    log: (message, detail) => logs.push({ message, detail })
  })
  const setStatus = (status: AgentStatus | null): void => {
    state.pane = { ...pane, ...state.pane, status }
  }
  return { pings, state, typed, logs, setStatus }
}

describe('listAgentMentionTerminalPanes', () => {
  it('lists only writable local panes whose identified agent is live', () => {
    const panes = listAgentMentionTerminalPanes({
      leaves: [
        leaf('claude', 1),
        leaf('unknown', 2),
        leaf('exited', 3, { lastAgentStatus: null }),
        leaf('stale', 4, { lastAgentStatusObservedLive: false }),
        leaf('closed', 5, { connected: false, writable: false }),
        leaf('ssh', 6, { ptyId: 'ssh:target-1@@pty-9' }),
        leaf('legacy', 7, { leafId: 'pane-7' })
      ],
      handleOf: (row) => `term_${row.ptyId}`,
      ptyOf: () => undefined,
      ownedSessionOf: () => null,
      agentOf: (_row, ptyId) => (ptyId === 'pty-unknown' ? undefined : 'claude'),
      reportedStateOf: () => null,
      nameOf: () => 'Fix login'
    })
    expect(panes.map((pane) => pane.terminalHandle)).toEqual(['term_pty-claude'])
    expect(panes[0]).toMatchObject({
      agent: 'claude',
      liveness: 'title',
      name: 'Fix login',
      workspaceId: 'repo::/w'
    })
  })

  it('lists an agent whose titles are off once hook, process or launch evidence shows it running', () => {
    const untitled = { lastAgentStatus: null, lastAgentStatusObservedLive: false }
    const panes = listAgentMentionTerminalPanes({
      leaves: [leaf('hooked', 1, untitled), leaf('exited', 2, untitled)],
      handleOf: (row) => `term_${row.ptyId}`,
      ptyOf: () => undefined,
      ownedSessionOf: () => null,
      agentOf: () => 'claude',
      // the exited pane still has a finished hook row naming it, but nothing shows it running
      reportedStateOf: (_row, ptyId) => (ptyId === 'pty-hooked' ? { status: 'working' } : null),
      nameOf: () => null
    })
    expect(panes).toEqual([
      expect.objectContaining({
        terminalHandle: 'term_pty-hooked',
        agent: 'claude',
        status: 'working',
        liveness: 'host'
      })
    ])
  })

  it('lists a reattached pane once the host confirms the agent process behind it', async () => {
    // a reattached pane keeps its title status but has lost the launch record that named it
    const probes = new AgentMentionProcessProbes<string>(15_000)
    const probed: string[] = []
    const list = () =>
      listAgentMentionTerminalPanes({
        leaves: [leaf('reattached', 1)],
        handleOf: (row) => `term_${row.ptyId}`,
        ptyOf: () => undefined,
        ownedSessionOf: () => null,
        agentOf: (_row, ptyId) => probes.confirmedAgent(ptyId, 'inc-1'),
        reportedStateOf: () => null,
        confirmAgentProcess: (_row, ptyId) =>
          probes.request(ptyId, 'inc-1', async () => {
            probed.push(ptyId)
            return 'claude'
          }),
        nameOf: () => null
      })
    expect(list()).toEqual([])
    await settleProbes()
    expect(list()).toEqual([
      expect.objectContaining({ terminalHandle: 'term_pty-reattached', agent: 'claude' })
    ])
    expect(probed).toEqual(['pty-reattached'])
  })
})

describe('AgentMentionProcessProbes', () => {
  it('throttles probes per pty and keeps an answer only for the incarnation it was made for', async () => {
    const clock = { now: 0 }
    const probes = new AgentMentionProcessProbes<string>(15_000, () => clock.now)
    let answer: string | null = 'claude'
    let runs = 0
    const probe = async () => {
      runs += 1
      return answer
    }
    probes.request('pty-a', 'inc-1', probe)
    probes.request('pty-a', 'inc-1', probe)
    await settleProbes()
    expect(runs).toBe(1)
    expect(probes.confirmedAgent('pty-a', 'inc-1')).toBe('claude')
    expect(probes.confirmedAgent('pty-a', 'inc-2')).toBeNull()

    probes.request('pty-a', 'inc-1', probe)
    expect(runs).toBe(1)

    // the agent exited: the next probe after the interval withdraws the answer
    answer = null
    clock.now += 15_000
    probes.request('pty-a', 'inc-1', probe)
    await settleProbes()
    expect(runs).toBe(2)
    expect(probes.confirmedAgent('pty-a', 'inc-1')).toBeNull()
  })
})

describe('AgentMentionTerminalPings.deliver', () => {
  it('types into an idle settled agent at once', async () => {
    const { pings, typed } = harness()
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).resolves.toBe('accepted')
    expect(typed).toEqual([{ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' }])
  })

  it('holds a ping while the agent is busy and types it once when it goes idle', async () => {
    const { pings, typed, setStatus } = harness()
    setStatus('working')
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).resolves.toBe('pending')
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).resolves.toBe('pending')
    await pings.flushHeld()
    expect(typed).toEqual([])

    setStatus('idle')
    await pings.flushHeld()
    await pings.flushHeld()
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).resolves.toBe('accepted')
    expect(typed.map((input) => input.pingId)).toEqual(['ping_1'])
  })

  it('waits for the settled gate even when the title says idle', async () => {
    const { pings, typed, state } = harness()
    state.settled = false
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).resolves.toBe('pending')
    state.settled = true
    await pings.flushHeld()
    expect(typed.map((input) => input.pingId)).toEqual(['ping_1'])
  })

  it('never types a held ping after its agent exits, even if an agent returns to the pane', async () => {
    const { pings, typed, state, setStatus } = harness()
    setStatus('working')
    await pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    const pane = state.pane
    state.pane = null
    await pings.flushHeld()
    state.pane = pane && { ...pane, status: 'idle' }
    await pings.flushHeld()
    expect(typed).toEqual([])
  })

  it('drops held pings when a different process now owns the pane', async () => {
    const { pings, typed, state, setStatus } = harness()
    setStatus('working')
    await pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    state.pane = state.pane && { ...state.pane, ptyId: 'pty-b', status: 'idle' }
    await pings.flushHeld()
    expect(typed).toEqual([])
  })

  it('refuses a terminal that is not running an agent', async () => {
    const { pings, state } = harness()
    state.pane = null
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).rejects.toMatchObject({ code: 'mention_target_unreachable' })
  })

  it('gives each idle period one ping: the next waits for a turn or the fallback', async () => {
    const { pings, typed, state, setStatus } = harness()
    await pings.deliver({ terminalHandle: 'term_a', text: 'one', pingId: 'ping_1' })
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'two', pingId: 'ping_2' })
    ).resolves.toBe('pending')
    await pings.flushHeld()
    expect(typed.map((input) => input.pingId)).toEqual(['ping_1'])

    setStatus('working')
    await pings.flushHeld()
    setStatus('idle')
    await pings.flushHeld()
    expect(typed.map((input) => input.pingId)).toEqual(['ping_1', 'ping_2'])

    await pings.deliver({ terminalHandle: 'term_a', text: 'three', pingId: 'ping_3' })
    state.now += AGENT_MENTION_TERMINAL_TURN_FALLBACK_MS
    await pings.flushHeld()
    expect(typed.map((input) => input.pingId)).toEqual(['ping_1', 'ping_2', 'ping_3'])
  })

  it('lets a retry type a ping whose first attempt was refused before any write', async () => {
    const { pings, typed, state } = harness()
    state.failures.push('before-write')
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).rejects.toMatchObject({ code: 'mention_undelivered' })
    expect(typed).toEqual([])

    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).resolves.toBe('accepted')
    await pings.flushHeld()
    expect(typed.map((input) => input.pingId)).toEqual(['ping_1'])
  })

  it('never retypes a ping whose failed attempt may have reached the pane', async () => {
    const { pings, typed, state } = harness()
    state.failures.push('after-write')
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).rejects.toMatchObject({ code: 'mention_undelivered' })

    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).resolves.toBe('accepted')
    state.now += AGENT_MENTION_TERMINAL_TURN_FALLBACK_MS
    await pings.flushHeld()
    expect(typed.map((input) => input.pingId)).toEqual(['ping_1'])
  })

  it('re-holds a held ping refused before any write and types it once, in order, on a later poll', async () => {
    const { pings, typed, state, setStatus } = harness()
    setStatus('working')
    await pings.deliver({ terminalHandle: 'term_a', text: 'one', pingId: 'ping_1' })
    await pings.deliver({ terminalHandle: 'term_a', text: 'two', pingId: 'ping_2' })
    setStatus('idle')
    state.failures.push('before-write')
    await pings.flushHeld()
    expect(typed).toEqual([])
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'one', pingId: 'ping_1' })
    ).resolves.toBe('pending')

    // backed off: the very next poll leaves it held
    await pings.flushHeld()
    expect(state.calls).toBe(1)

    state.now += 60_000
    await pings.flushHeld()
    await pings.flushHeld()
    expect(typed.map((input) => input.pingId)).toEqual(['ping_1'])

    setStatus('working')
    await pings.flushHeld()
    setStatus('idle')
    await pings.flushHeld()
    expect(typed.map((input) => input.pingId)).toEqual(['ping_1', 'ping_2'])
  })

  it('drops a held ping on a permanent refusal without retrying it', async () => {
    const { pings, typed, state, logs, setStatus } = harness()
    setStatus('working')
    await pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    setStatus('idle')
    state.refusal = TERMINAL_INPUT_TOO_LARGE_ERROR
    state.failures.push('before-write')
    await pings.flushHeld()
    state.now += 60_000
    await pings.flushHeld()
    expect(state.calls).toBe(1)
    expect(typed).toEqual([])
    expect(logs.map((log) => log.detail)).toContainEqual(
      expect.objectContaining({ pingId: 'ping_1', refusal: TERMINAL_INPUT_TOO_LARGE_ERROR })
    )
  })

  it('drops a held ping with a warning once its pre-write refusals reach the cap', async () => {
    const { pings, typed, state, logs, setStatus } = harness()
    setStatus('working')
    await pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    setStatus('idle')
    state.failures.push(...Array.from({ length: 10 }, () => 'before-write' as const))
    for (let poll = 0; poll < AGENT_MENTION_HELD_PING_MAX_ATTEMPTS + 2; poll += 1) {
      await pings.flushHeld()
      state.now += 60_000
    }
    expect(state.calls).toBe(AGENT_MENTION_HELD_PING_MAX_ATTEMPTS)
    expect(typed).toEqual([])
    expect(logs.map((log) => log.detail)).toContainEqual(
      expect.objectContaining({
        pingId: 'ping_1',
        refusal: 'terminal_not_writable',
        attempts: AGENT_MENTION_HELD_PING_MAX_ATTEMPTS
      })
    )
  })

  it('types a multi-line turn as one orchestration prompt', async () => {
    const { pings, typed } = harness()
    const text = formatAgentMentionTurn({
      sender: { handle: 'alpha', agent: 'codex', name: 'Tests', kind: 'terminal' },
      origin: 'agent',
      pingId: 'ping_abcdefgh',
      replyTo: null,
      text: 'first line\nsecond line'
    })
    await pings.deliver({ terminalHandle: 'term_a', text, pingId: 'ping_abcdefgh' })
    expect(typed).toEqual([{ terminalHandle: 'term_a', text, pingId: 'ping_abcdefgh' }])
    // No lead line: sendTerminalAgentPrompt pastes one bracketed frame, then submits.
    expect(agentMentionPingPromptOptions('ping_abcdefgh')).toMatchObject({
      inputKind: 'orchestration',
      requestId: 'ping_abcdefgh'
    })
    expect(agentMentionPingPromptOptions('ping_abcdefgh')).not.toHaveProperty('leadLine')
  })
})

describe('AgentMentionTerminalPings with host-only liveness', () => {
  it('checks the agent still runs before typing into a pane only the host sees live', async () => {
    const { pings, typed, state } = harness()
    state.pane = state.pane && { ...state.pane, liveness: 'host', status: null }
    state.running = false
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).rejects.toMatchObject({ code: 'mention_undelivered' })
    expect(state.calls).toBe(0)

    state.running = true
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).resolves.toBe('accepted')
    expect(typed.map((input) => input.pingId)).toEqual(['ping_1'])
  })

  it('leaves an unknown status to the settled gate', async () => {
    const { pings, typed, state, setStatus } = harness()
    setStatus(null)
    state.settled = false
    await expect(
      pings.deliver({ terminalHandle: 'term_a', text: 'hi', pingId: 'ping_1' })
    ).resolves.toBe('pending')
    state.settled = true
    await pings.flushHeld()
    expect(typed.map((input) => input.pingId)).toEqual(['ping_1'])
  })
})

describe('AgentMentionTerminalPings onSettled', () => {
  it('reports a held ping accepted once it is typed, and never for one typed at once', async () => {
    const { pings, setStatus } = harness()
    const fates: [string, AgentMentionTerminalFate][] = []
    const onSettled = (pingId: string) => (fate: AgentMentionTerminalFate) =>
      fates.push([pingId, fate])
    await expect(
      pings.deliver({
        terminalHandle: 'term_a',
        text: 'now',
        pingId: 'ping_0',
        onSettled: onSettled('ping_0')
      })
    ).resolves.toBe('accepted')
    setStatus('working')
    await pings.deliver({
      terminalHandle: 'term_a',
      text: 'later',
      pingId: 'ping_1',
      onSettled: onSettled('ping_1')
    })
    // the poll must see ping_0's turn, or ping_1 waits out the post-type fallback
    await pings.flushHeld()
    setStatus('idle')
    await pings.flushHeld()
    await pings.flushHeld()
    expect(fates).toEqual([['ping_1', 'accepted']])
  })

  it('reports each held ping dropped once when its agent goes away, even if a callback throws', async () => {
    const { pings, state, setStatus, logs } = harness()
    const fates: [string, AgentMentionTerminalFate][] = []
    setStatus('working')
    await pings.deliver({
      terminalHandle: 'term_a',
      text: 'one',
      pingId: 'ping_1',
      onSettled: () => {
        throw new Error('listener broke')
      }
    })
    await pings.deliver({
      terminalHandle: 'term_a',
      text: 'two',
      pingId: 'ping_2',
      onSettled: (fate) => fates.push(['ping_2', fate])
    })
    state.pane = null
    await pings.flushHeld()
    await pings.flushHeld()
    expect(fates).toEqual([['ping_2', 'dropped']])
    expect(logs.map((log) => log.detail)).toContainEqual(
      expect.objectContaining({ pingId: 'ping_1', fate: 'dropped', error: 'listener broke' })
    )
  })
})
