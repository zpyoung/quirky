import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from './server'
import { PANE, GOOD_PANE, FRESH_PANE, RUNNING_SHELL } from './server.test-fixtures'
import {
  baselineOf,
  inferInterrupt,
  postHook,
  relayStatus,
  statusRow
} from './hook-status-row-fixture'

let server: AgentHookServer

beforeEach(() => {
  _internals.resetCachesForTests()
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  server = new AgentHookServer()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const at = (ms: number): void => {
  vi.setSystemTime(ms)
}

const claudeTurn = (prompt: string, startedAt: number) => ({
  state: 'working' as const,
  prompt,
  agentType: 'claude',
  mainAgent: { state: 'working' as const, stateStartedAt: startedAt }
})

describe('what an inferred interrupt accepts and refuses', () => {
  it('keeps Codex lead state terminal after a confirmed interrupt', () => {
    const listener = vi.fn()
    server.setListener(listener)
    const providerSession = () => ({
      key: 'session_id' as const,
      id: 'codex-interrupt-session-1'
    })
    relayStatus(
      server,
      { state: 'working', prompt: 'long task', agentType: 'codex', model: 'gpt-5.6-sol' },
      { providerSession: providerSession(), hookEventName: 'UserPromptSubmit' }
    )
    at(1_500)
    relayStatus(
      server,
      { state: 'done', prompt: 'long task', agentType: 'codex', interrupted: true },
      { providerSession: providerSession(), hookEventName: 'Interrupt' }
    )

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        state: 'done',
        prompt: 'long task',
        agentType: 'codex',
        providerSession: providerSession(),
        interrupted: true,
        receivedAt: 1_500,
        stateStartedAt: 1_500
      })
    ])
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({
        paneKey: PANE,
        providerSession: providerSession(),
        payload: expect.objectContaining({ state: 'done', interrupted: true })
      })
    )

    at(17_000)
    relayStatus(
      server,
      { state: 'done', prompt: 'long task', agentType: 'codex' },
      { hookEventName: 'SubagentStop', toolAgentId: 'delayed-child' }
    )

    expect(statusRow(server)).toMatchObject({
      state: 'done',
      model: 'gpt-5.6-sol',
      prompt: 'long task'
    })
  })

  it('does not infer an interrupt while a subagent child is still working', () => {
    relayStatus(server, {
      state: 'working',
      prompt: 'review loop',
      agentType: 'claude',
      // Why: a working pane can be child-driven while the lead is idle; Ctrl+C doesn't stop children, so no terminal-done may be inferred here.
      subagents: [{ id: 'a1', state: 'working', startedAt: 900 }]
    })
    at(1_500)

    expect(inferInterrupt(server)).toBe(false)
    expect(statusRow(server)).toMatchObject({ state: 'working' })
  })

  // Why: a row from a host too old to publish `mainAgent` cannot say whether its `working` is the
  // main agent's own turn or a shell holding an idle main agent open, so the evidence guard stays for it.
  it('does not infer an interrupt while Claude reports a background shell and the row carries no main agent fact', () => {
    const payload = { state: 'working' as const, prompt: 'run in background', agentType: 'claude' }
    relayStatus(server, payload, { claudeRunningNonAgentTask: true })
    at(1_500)
    expect(inferInterrupt(server)).toBe(false)
    expect(statusRow(server)).toMatchObject({ state: 'working' })

    at(2_000)
    relayStatus(server, payload, { claudeRunningNonAgentTask: false })
    at(2_500)
    expect(inferInterrupt(server)).toBe(true)
  })

  it('infers a cancel of a live Claude main agent turn and keeps the shell it leaves running as monitoring', () => {
    relayStatus(server, claudeTurn('run in background', 900), { claudeRunningNonAgentTask: true })
    at(1_500)

    expect(inferInterrupt(server)).toBe(true)
    // Why: Ctrl+C ended the main agent's turn, not the shell the inventory reported. The synthesized
    // row is the fold of the cancelled main agent with that shell, so it monitors; the verdict rides
    // `mainAgent.outcome`, and `interrupted` is a done-row flag the normalizer keeps off it.
    const inferred = statusRow(server)
    expect(inferred).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: 1_500 }
    })
    expect(inferred.interrupted).toBeUndefined()
    expect(server._getStateForTests().claudeRunningNonAgentTaskPaneKeys.has(PANE)).toBe(true)
  })

  it("starts a relayed Claude pane's cancel clock at each cancel, not at an earlier one", () => {
    relayStatus(server, claudeTurn('first', 900))
    at(1_500)
    expect(inferInterrupt(server)).toBe(true)

    // Why: the relay owns this pane's main agent record, so the host's local one still says the
    // first cancel; the second cancel must not inherit that clock.
    at(5_000)
    relayStatus(server, claudeTurn('second', 5_000))
    at(6_000)
    expect(inferInterrupt(server)).toBe(true)
    expect(statusRow(server)).toMatchObject({
      state: 'done',
      mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: 6_000 }
    })
  })

  it('infers a cancel of a live Claude main agent turn beside a working subagent and keeps the row working', () => {
    relayStatus(server, {
      ...claudeTurn('delegate', 900),
      subagents: [{ id: 'a1', state: 'working', startedAt: 900 }]
    })
    at(1_500)

    expect(inferInterrupt(server)).toBe(true)
    // Why: the child outlives the cancel (a relayed pane has no local roster, so the row's own
    // snapshots are the evidence); the main agent's verdict is recorded without retiring the child.
    expect(statusRow(server)).toMatchObject({
      state: 'working',
      subagents: [{ id: 'a1', state: 'working' }],
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
    expect(statusRow(server).workingMode).toBeUndefined()
  })

  it('does not infer a cancel at the idle prompt of a Claude row held open by child work', () => {
    relayStatus(
      server,
      {
        state: 'working',
        workingMode: 'monitoring',
        prompt: 'run in background',
        agentType: 'claude',
        mainAgent: { state: 'done', stateStartedAt: 900 }
      },
      { claudeRunningNonAgentTask: true }
    )
    at(1_500)

    // Why: the main agent is already settled; Ctrl+C at its prompt stops nothing the row shows.
    expect(inferInterrupt(server)).toBe(false)
    expect(statusRow(server)).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done' }
    })
  })

  it('blocks local HTTP interrupt inference for provider-owned work without exposing transport metadata', async () => {
    vi.useRealTimers()
    await server.start({ env: 'production' })
    try {
      await postHook(server, {
        hook_event_name: 'UserPromptSubmit',
        prompt: 'run in background'
      })
      await postHook(server, { hook_event_name: 'Stop', background_tasks: [RUNNING_SHELL] })

      expect(statusRow(server)).not.toHaveProperty('claudeRunningNonAgentTask')
      expect(statusRow(server)).toMatchObject({ state: 'working', workingMode: 'monitoring' })
      expect(inferInterrupt(server, 'plain-escape')).toBe(false)

      await postHook(server, {
        hook_event_name: 'Stop',
        background_tasks: [],
        session_crons: [{ id: 'cron-1' }]
      })
      expect(server._getStateForTests().claudeActiveSessionCronPaneKeys.has(PANE)).toBe(true)
      expect(inferInterrupt(server)).toBe(false)
    } finally {
      server.stop()
    }
  })

  it('uses replayed Claude background metadata only before a live observation', () => {
    const payload = { state: 'working' as const, prompt: 'stale replay', agentType: 'claude' }
    const replay = { isReplay: true, claudeRunningNonAgentTask: true }
    relayStatus(server, payload, replay)
    at(1_500)
    expect(inferInterrupt(server)).toBe(false)

    relayStatus(server, payload, { claudeRunningNonAgentTask: false })
    at(2_000)
    relayStatus(server, payload, replay)
    at(2_500)
    expect(inferInterrupt(server)).toBe(true)
  })

  it('does not apply Claude background metadata from a rejected remote status', () => {
    relayStatus(
      server,
      { state: 'waiting', prompt: 'approve shell', agentType: 'claude', toolName: 'Bash' },
      { hookEventName: 'PermissionRequest', claudeRunningNonAgentTask: true }
    )
    const waiting = statusRow(server)

    relayStatus(
      server,
      { state: 'working', prompt: 'approve shell', agentType: 'claude', toolName: 'OtherTool' },
      { hookEventName: 'PreToolUse', claudeRunningNonAgentTask: false }
    )

    expect(statusRow(server)).toEqual(waiting)
    expect(server._getStateForTests().claudeRunningNonAgentTaskPaneKeys.has(PANE)).toBe(true)
  })

  it('carries idle subagent rows through an inferred interrupt', () => {
    relayStatus(server, {
      state: 'working',
      prompt: 'wrap up',
      agentType: 'claude',
      subagents: [{ id: 'a1', state: 'idle', startedAt: 900, agentType: 'probe1' }]
    })
    at(1_500)

    expect(inferInterrupt(server)).toBe(true)
    expect(statusRow(server)).toMatchObject({
      state: 'done',
      interrupted: true,
      subagents: [expect.objectContaining({ id: 'a1', state: 'idle' })]
    })
  })

  it('preserves an inferred interrupted row when OpenCode immediately reports SessionIdle', () => {
    const listener = vi.fn()
    server.setListener(listener)
    relayStatus(server, { state: 'working', prompt: 'long task', agentType: 'opencode' })
    at(1_500)
    expect(inferInterrupt(server, 'plain-escape', { inputCount: 2 })).toBe(true)

    at(1_501)
    relayStatus(server, { state: 'done', prompt: 'long task', agentType: 'opencode' })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        state: 'done',
        prompt: 'long task',
        agentType: 'opencode',
        interrupted: true,
        receivedAt: 1_500,
        stateStartedAt: 1_500
      })
    ])
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({
        paneKey: PANE,
        payload: expect.objectContaining({ state: 'done', interrupted: true })
      })
    )
  })

  it('rejects inferred interrupts when a same-millisecond prompt update changed the row', () => {
    relayStatus(server, { state: 'working', prompt: 'first task', agentType: 'codex' })
    const baseline = statusRow(server)
    relayStatus(server, { state: 'working', prompt: 'second task', agentType: 'codex' })

    expect(inferInterrupt(server, 'plain-escape', baselineOf(baseline))).toBe(false)
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'working', prompt: 'second task', agentType: 'codex' })
    ])
  })

  it.each(['opencode', 'opencode2', 'copilot'] as const)(
    'rejects single plain Escape inference for %s',
    (agentType) => {
      relayStatus(server, { state: 'working', prompt: 'long task', agentType })
      at(1_500)

      expect(inferInterrupt(server, 'plain-escape')).toBe(false)
      expect(server.getStatusSnapshot()).toEqual([
        expect.objectContaining({ state: 'working', prompt: 'long task', agentType })
      ])
    }
  )

  it.each(['opencode', 'opencode2', 'copilot'] as const)(
    'accepts double plain Escape inference for %s',
    (agentType) => {
      relayStatus(server, { state: 'working', prompt: 'long task', agentType })
      at(1_500)

      expect(inferInterrupt(server, 'plain-escape', { inputCount: 2 })).toBe(true)
      expect(server.getStatusSnapshot()).toEqual([
        expect.objectContaining({
          state: 'done',
          prompt: 'long task',
          agentType,
          interrupted: true
        })
      ])
    }
  )

  it('rejects Ctrl+C inference for Droid', () => {
    relayStatus(server, { state: 'working', prompt: 'long task', agentType: 'droid' })
    at(1_500)

    expect(inferInterrupt(server)).toBe(false)
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'working', prompt: 'long task', agentType: 'droid' })
    ])
  })

  it('rejects malformed inferred interrupt requests without throwing', () => {
    relayStatus(server, { state: 'working', prompt: 'long task', agentType: 'codex' })
    const valid = {
      paneKey: PANE,
      baselineUpdatedAt: 1_000,
      baselineStateStartedAt: 1_000,
      baselinePrompt: 'long task',
      baselineAgentType: 'codex',
      intent: 'ctrl-c'
    }
    const malformed: unknown[] = [
      { ...valid, paneKey: 'tab-1:0' },
      { ...valid, intent: 'sigint' },
      { ...valid, baselineUpdatedAt: '1_000' },
      { ...valid, baselinePrompt: 123 }
    ]

    for (const request of malformed) {
      expect(() =>
        server.inferInterrupt(request as Parameters<AgentHookServer['inferInterrupt']>[0])
      ).not.toThrow()
      expect(
        server.inferInterrupt(request as Parameters<AgentHookServer['inferInterrupt']>[0])
      ).toBe(false)
    }
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'working', prompt: 'long task', agentType: 'codex' })
    ])
  })

  it('matches renderer unknown sentinel to an omitted hook agent type', () => {
    relayStatus(server, { state: 'working', prompt: 'custom hook' })
    at(1_500)

    expect(inferInterrupt(server, 'ctrl-c', { baselineAgentType: 'unknown' })).toBe(true)
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'done', prompt: 'custom hook', interrupted: true })
    ])
  })

  it('rejects inferred interrupts for stale and non-working rows', () => {
    relayStatus(server, { state: 'waiting', prompt: 'permission', agentType: 'codex' })
    expect(inferInterrupt(server, 'plain-escape')).toBe(false)

    relayStatus(
      server,
      { state: 'working', prompt: 'old task', agentType: 'codex' },
      { paneKey: FRESH_PANE, tabId: 'tab-fresh' }
    )
    const stale = statusRow(server, FRESH_PANE)
    at(stale.receivedAt + 30 * 60 * 1000 + 1)
    expect(inferInterrupt(server, 'plain-escape', baselineOf(stale))).toBe(false)
  })

  it('applies inferred interrupts for arbitrary agent types and Ctrl+C intent', () => {
    relayStatus(
      server,
      { state: 'working', prompt: 'custom task', agentType: 'custom-agent' },
      { paneKey: GOOD_PANE, tabId: 'tab-good' }
    )
    at(1_250)

    expect(inferInterrupt(server)).toBe(true)
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: GOOD_PANE,
        state: 'done',
        prompt: 'custom task',
        agentType: 'custom-agent',
        interrupted: true
      })
    ])
  })
})

describe('the main agent fact on an inferred interrupt', () => {
  it('publishes the synthesized done as a cancelled main agent turn', () => {
    relayStatus(server, { state: 'working', prompt: 'long task', agentType: 'claude' })
    at(1_500)

    expect(inferInterrupt(server)).toBe(true)
    expect(statusRow(server)).toMatchObject({
      state: 'done',
      interrupted: true,
      mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: 1_500 }
    })
  })

  // Why: the synthesized Codex row is a plain done; it would retire the child its combine keeps working.
  it('refuses a cancel of a working Codex main agent beside a live child', () => {
    relayStatus(server, {
      state: 'working',
      prompt: 'delegate',
      agentType: 'codex',
      subagents: [{ id: 'child-1', state: 'working', startedAt: 900 }],
      mainAgent: { state: 'working', stateStartedAt: 900 }
    })
    const baseline = statusRow(server)
    at(1_500)

    expect(inferInterrupt(server)).toBe(false)
    expect(statusRow(server)).toEqual(baseline)
  })

  it('refuses a cancel at the idle prompt of a main agent a watch loop holds open', () => {
    relayStatus(server, {
      state: 'working',
      workingMode: 'monitoring',
      prompt: 'watch it',
      agentType: 'gemini',
      mainAgent: { state: 'done', stateStartedAt: 800 }
    })
    const baseline = statusRow(server)
    at(1_500)

    expect(inferInterrupt(server)).toBe(false)
    // Why: the main agent already settled; Ctrl+C at its prompt stops nothing the row shows.
    expect(statusRow(server)).toEqual(baseline)
  })
})
