import { beforeEach, describe, expect, it } from 'vitest'
import { markClaudeLeadTurnInterrupted } from './agent-hook-listener/providers/claude-roster-state'
import { MAX_AGENT_HOOK_STATUS_CACHE_PANES } from './agent-hook-status-cache'
import { makePaneKey } from './stable-pane-id'
import {
  CLAUDE_PREVIOUS_PROMPT_ID,
  CLAUDE_PROMPT_ID,
  hookPane,
  PANE_KEY
} from './agent-hook-listener-test-harness'

let pane: ReturnType<typeof hookPane>

beforeEach(() => {
  pane = hookPane('claude')
})

const send = (payload: Record<string, unknown>) => pane.post(payload)
const accept = (payload: Record<string, unknown>) => pane.accept(payload)
const claude = (payload: Record<string, unknown>) => pane.post(payload)?.payload
const prompt = (text: string) => ({ hook_event_name: 'UserPromptSubmit', prompt: text })
const bashRequest = (command: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name: 'PermissionRequest',
  tool_name: 'Bash',
  tool_input: { command },
  ...extra
})

describe('shared agent-hook-listener', () => {
  it('normalizes a Claude UserPromptSubmit body to a working state', () => {
    const event = pane.post(prompt('hello'), {
      tabId: 'tab-1',
      worktreeId: 'wt',
      env: 'production',
      version: '1'
    })
    expect(event).toMatchObject({
      paneKey: PANE_KEY,
      connectionId: null,
      payload: { state: 'working', prompt: 'hello', agentType: 'claude' }
    })
  })

  it('trims surrounding whitespace from extracted prompt text', () => {
    expect(claude(prompt('   hi   '))?.prompt).toBe('hi')
  })

  it('normalizes a Claude-compatible StopFailure to done without copying provider error text', () => {
    send(prompt('say hi'))

    const failed = claude({
      hook_event_name: 'StopFailure',
      error: 'invalid_request',
      error_details: 'model is not supported',
      last_assistant_message: 'API Error: model is not supported'
    })

    expect(failed).toMatchObject({ state: 'done', prompt: 'say hi', agentType: 'claude' })
    expect(failed?.lastAssistantMessage).toBeUndefined()
  })

  it('maps Claude SessionStart to an idle done row so a resumed session earns its sidebar row before the first prompt', () => {
    const id = '44444444-4444-4444-8444-444444444444'
    const event = send({ hook_event_name: 'SessionStart', source: 'resume', session_id: id })

    // Why: 'working' would show a phantom spinner on an idle TUI; a session-boundary
    // 'done' renders the row idle, which is the truth at SessionStart.
    expect(event?.payload).toMatchObject({
      state: 'done',
      prompt: '',
      agentType: 'claude',
      sessionBoundary: true
    })
    expect(event?.payload.interrupted).toBeUndefined()
    expect(event?.hookEventName).toBe('SessionStart')
    // Why: SessionStart carries resume identity, so in-app resume works before any prompt.
    expect(event?.providerSession).toMatchObject({ key: 'session_id', id })
  })

  it('resets stale Claude turn state when SessionStart announces a new session on the pane', () => {
    accept(prompt('fix bug'))
    accept({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } })
    accept({ hook_event_name: 'SubagentStart', agent_id: 'agent-1' })

    const event = accept({ hook_event_name: 'SessionStart', source: 'startup' })

    // Why: a new process owns the pane; stale prompt/tool/children must not survive
    // into the fresh session's idle row or gate it back up to 'working'.
    expect(event?.payload).toMatchObject({ state: 'done', prompt: '' })
    expect(event?.payload.toolName).toBeUndefined()
    expect(event?.payload.subagents).toBeUndefined()
  })

  it('keeps the running Claude turn when SessionStart comes from a compact restart or a child session', () => {
    accept(prompt('say hi'))
    const sessionStart = { hook_event_name: 'SessionStart' }

    // Why: unknown/missing sources fail closed — only startup/resume/clear are idle boundaries.
    // Auto-compact restarts mid-turn (PreCompact/PostCompact own that lifecycle) and a
    // child-attributed SessionStart must not flip the lead's live turn to an idle row.
    expect(send({ ...sessionStart, source: 'compact' })).toBeNull()
    expect(send(sessionStart)).toBeNull()
    expect(send({ ...sessionStart, source: 'startup', agent_id: 'agent-7' })).toBeNull()

    const stopped = accept({ hook_event_name: 'Stop' })
    expect(stopped?.payload).toMatchObject({ state: 'done', prompt: 'say hi' })
    expect(stopped?.payload.sessionBoundary).toBeUndefined()
  })

  it('rejects oversized paneKey', () => {
    const oversized = hookPane('claude', pane.state, 'x'.repeat(300))
    expect(oversized.post(prompt('hi'))).toBeNull()
  })

  it('resumes work for task notifications without replacing the cached prompt', () => {
    send(prompt('fix login'))
    const event = send(
      prompt('<task-notification> <task-id>bzthj2b8r</task-id> <tool-use-id>t1</tool-use-id>')
    )
    expect(event?.payload).toMatchObject({ state: 'working', prompt: 'fix login' })
    expect(event?.hasExplicitPrompt).toBe(false)
  })

  it('keeps the real request when a nested transcript summarizer submits its prompt', () => {
    accept(prompt('Add the daily digest'))
    const event = accept(
      prompt(
        '=== Transcript of a conversation between a human and Claude Code ===\nUser: Add the daily digest'
      )
    )

    expect(event?.payload.prompt).toBe('Add the daily digest')
    expect(event?.hasExplicitPrompt).toBe(false)
    expect(pane.state.lastPromptByPaneKey.get(PANE_KEY)).toBe('Add the daily digest')
    expect(accept({ hook_event_name: 'Stop' })?.payload.prompt).toBe('Add the daily digest')
  })

  it('emits a harness-injected UserPromptSubmit with an empty uncached prompt', () => {
    const event = send(prompt('<system-reminder>background context</system-reminder>'))
    expect(event?.payload).toMatchObject({ state: 'working', prompt: '' })
    expect(event?.hasExplicitPrompt).toBe(false)
  })

  it('does not leave working after a compact-summary UserPromptSubmit (issue #11352)', () => {
    // Live repro: after /compact Claude injects "This session is being continued…" with no Stop.
    const summary =
      'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.'
    expect(send(prompt(summary))).toBeNull()
  })

  const compactTurn = { prompt_id: CLAUDE_PROMPT_ID, session_id: 'session-a' }
  const beforeCompact = {
    ...prompt('work before compact'),
    prompt_id: CLAUDE_PREVIOUS_PROMPT_ID,
    session_id: 'session-a'
  }

  it('maps a Claude manual compact lifecycle, ignoring the pre-validation event', () => {
    accept(beforeCompact)
    // Why: PreCompact fires before the compact is validated — an aborted compact emits it alone —
    // so it is neither registered nor mapped. Only the completion may move the pane.
    const pre = accept({ hook_event_name: 'PreCompact', trigger: 'manual', ...compactTurn })
    expect(pre).toBeNull()
    expect(pane.state.lastStatusByPaneKey.get(PANE_KEY)?.payload.state).toBe('working')

    const post = accept({ hook_event_name: 'PostCompact', trigger: 'manual', ...compactTurn })
    expect(post?.payload).toMatchObject({
      state: 'done',
      agentType: 'claude',
      sessionBoundary: true
    })
  })

  it('keeps the preceding user prompt on the completed compact row', () => {
    accept(beforeCompact)
    const post = accept({ hook_event_name: 'PostCompact', trigger: 'manual', ...compactTurn })
    expect(post?.payload).toMatchObject({ state: 'done', prompt: 'work before compact' })
  })

  it('treats a custom-element paste as an explicit user turn, not machinery', () => {
    send(prompt('fix login'))
    // Why: a real prompt starting with an unknown kebab tag (<my-custom-element>)
    // is the user's turn — it must reset the cached prompt and count as explicit,
    // so interrupt recovery does not leave the pane visibly done.
    const event = send(prompt('<my-custom-element> render this component'))
    expect(event?.payload.prompt).toBe('<my-custom-element> render this component')
    expect(event?.hasExplicitPrompt).toBe(true)
  })

  it('isolates caches between listener instances', () => {
    send(prompt('first'))
    // The second listener has no cached prompt for this paneKey, so a tool
    // event without a fresh prompt should produce empty prompt string.
    const event = hookPane('claude').post({
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      tool_input: { file_path: '/etc/hosts' }
    })
    expect(event?.payload.prompt).toBe('')
  })

  it('bounds Amp thread-scoped caches for a long-lived pane', () => {
    const amp = hookPane('amp')
    let latestPrompt = ''
    for (let i = 0; i < 40; i++) {
      const threadId = `thread-${i}`
      const started = amp.post({
        hookEventName: 'agent.start',
        threadId,
        message: `prompt ${i}`
      })
      expect(started?.payload.state).toBe('working')

      const ended = amp.post({ hookEventName: 'agent.end', threadId, status: 'completed' })
      expect(ended?.payload.state).toBe('done')
      latestPrompt = ended?.payload.prompt ?? ''
    }

    const scopedPrefix = `${PANE_KEY}\0amp:`
    const { lastPromptByPaneKey, lastToolByPaneKey, ampCompletedCacheKeys } = amp.state
    for (const keys of [
      lastPromptByPaneKey.keys(),
      lastToolByPaneKey.keys(),
      ampCompletedCacheKeys
    ]) {
      expect([...keys].filter((key) => key.startsWith(scopedPrefix)).length).toBeLessThanOrEqual(32)
    }
    expect(lastPromptByPaneKey.has(`${scopedPrefix}thread-0`)).toBe(false)
    expect(lastPromptByPaneKey.get(`${scopedPrefix}thread-39`)).toBe('prompt 39')
    expect(latestPrompt).toBe('prompt 39')
  })
})

describe('the main agent verdict across a child-induced wait', () => {
  const childStart = { hook_event_name: 'SubagentStart', agent_id: 'a1' }

  it('restores the cancelled verdict when a child permission pause clears', () => {
    claude(prompt('go'))
    claude(childStart)
    const cancelled = claude({ hook_event_name: 'Stop', is_interrupt: true })
    expect(cancelled?.mainAgent).toEqual({
      state: 'done',
      outcome: 'cancellation',
      stateStartedAt: expect.any(Number)
    })
    const settledAt = cancelled?.mainAgent?.stateStartedAt
    const settled = { state: 'done', outcome: 'cancellation', stateStartedAt: settledAt }

    // The child's wait is child work: the main agent is still the cancelled turn, on its own clock.
    expect(claude(bashRequest('rm -rf build', { agent_id: 'a1' }))).toMatchObject({
      state: 'waiting',
      mainAgent: settled
    })

    // The child's pause displaced the main agent; clearing it must give the verdict and clock back.
    expect(claude({ hook_event_name: 'SubagentStop', agent_id: 'a1' })).toMatchObject({
      state: 'done',
      interrupted: true,
      mainAgent: settled
    })
  })

  it('publishes the displaced main agent, not the child, while a child owns the wait', () => {
    claude(prompt('go'))
    const running = claude(childStart)
    expect(claude(bashRequest('rm -rf build', { agent_id: 'a1' }))).toMatchObject({
      state: 'waiting',
      mainAgent: { state: 'working', stateStartedAt: running?.mainAgent?.stateStartedAt }
    })

    // A wait the main agent raised itself is its own state.
    expect(claude(bashRequest('rm -rf dist'))).toMatchObject({
      state: 'waiting',
      mainAgent: { state: 'waiting' }
    })
  })

  it('clears the verdict when a new turn starts', () => {
    claude(prompt('go'))
    claude({ hook_event_name: 'StopFailure', error: 'invalid_request' })
    expect(claude(prompt('again'))?.mainAgent).toEqual({
      state: 'working',
      stateStartedAt: expect.any(Number)
    })
  })
})

describe('the main agent verdict from an inferred interrupt', () => {
  // Current Claude sends no hook on a cancel and no `is_interrupt` on Stop, so the cancellation
  // enters the main agent record from Quirky's inferred interrupt and rides into the next real Stop.
  it('carries the inferred cancellation into the next plain Stop', () => {
    claude(prompt('go'))
    markClaudeLeadTurnInterrupted(pane.state, PANE_KEY)
    const lead = pane.state.claudeLeadStateByPaneKey.get(PANE_KEY)
    expect(lead).toMatchObject({ state: 'done', outcome: 'cancellation' })

    expect(claude({ hook_event_name: 'Stop' })).toMatchObject({
      state: 'done',
      interrupted: true,
      mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: lead?.stateStartedAt }
    })
  })

  it('records the folder a Claude session started in, not the one its Bash tool moved to', () => {
    const sessionId = '55555555-5555-4555-8555-555555555555'
    const sessionStart = (source: string, session_id: string, cwd: string) =>
      accept({ hook_event_name: 'SessionStart', source, session_id, cwd })
    accept({ ...prompt('go'), session_id: sessionId, cwd: '/repo/pkg' })
    // Claude's hook cwd follows `cd` inside its Bash tool.
    const afterCd = accept({
      hook_event_name: 'PostToolUse',
      session_id: sessionId,
      tool_name: 'Bash',
      cwd: '/repo/pkg/sub'
    })
    const cleared = sessionStart('clear', '66666666-6666-4666-8666-666666666666', '/repo/pkg')
    const resumed = sessionStart('resume', '77777777-7777-4777-8777-777777777777', '/elsewhere')

    expect(afterCd?.providerSession).toMatchObject({ id: sessionId, cwd: '/repo/pkg' })
    expect(cleared?.providerSession?.cwd).toBe('/repo/pkg')
    expect(resumed?.providerSession?.cwd).toBe('/elsewhere')
  })

  it('keeps the last Claude effort level across hooks that do not report one', () => {
    const session_id = '88888888-8888-4888-8888-888888888888'
    const bashEnd = { hook_event_name: 'PostToolUse', session_id, tool_name: 'Bash' }
    accept({ ...bashEnd, effort: { level: 'high' } })
    const next = accept({ ...prompt('again'), session_id })
    const subagent = accept({ ...bashEnd, agent_id: 'child-1', effort: { level: 'low' } })

    expect(next?.providerSession?.effort).toBe('high')
    expect(subagent?.providerSession?.effort).toBe('high')
  })
})

describe('Claude MCP elicitation', () => {
  const elicit = { hook_event_name: 'Elicitation', mcp_server_name: 'server' }
  const answer = (action: string) => ({
    hook_event_name: 'ElicitationResult',
    mcp_server_name: 'server',
    action
  })

  it('shows Needs You while an MCP elicitation is open, then returns to working', () => {
    expect(claude(prompt('approve the server'))?.state).toBe('working')
    const tool = claude({
      hook_event_name: 'PreToolUse',
      tool_name: 'mcp__server__tool',
      tool_use_id: 'toolu_1',
      tool_input: { query: 'x' }
    })
    expect(tool).toMatchObject({ state: 'working', toolName: 'mcp__server__tool' })

    const waiting = claude({
      ...elicit,
      session_id: 'session-a',
      message: 'Allow this?',
      mode: 'form'
    })
    expect(waiting).toMatchObject({
      state: 'waiting',
      mainAgent: { state: 'waiting' },
      toolName: 'mcp__server__tool'
    })
    expect(waiting?.interactivePrompt).toBeUndefined()

    const resumed = claude({
      hook_event_name: 'ElicitationResult',
      session_id: 'session-a',
      action: 'accept',
      mode: 'form',
      elicitation_id: 'elicit_1'
    })
    expect(resumed).toMatchObject({
      state: 'working',
      mainAgent: { state: 'working' },
      toolName: 'mcp__server__tool'
    })
  })

  it('settles back to done when a server elicits while the session is idle', () => {
    claude(prompt('go'))
    claude({ hook_event_name: 'Stop' })
    expect(claude({ ...elicit, mode: 'url' })?.state).toBe('waiting')
    expect(claude(answer('cancel'))).toMatchObject({ state: 'done', mainAgent: { state: 'done' } })
  })

  it('settles to done when the listener has no record of the session', () => {
    claude({ ...elicit, mode: 'url' })
    expect(claude(answer('accept'))).toMatchObject({ state: 'done', mainAgent: { state: 'done' } })
  })

  it('voids the previous session when an elicitation arrives for a replacement', () => {
    claude({ hook_event_name: 'Stop', session_id: 'session-a', session_crons: [{ id: 'cron-1' }] })
    expect(pane.state.claudeActiveSessionCronPaneKeys.has(PANE_KEY)).toBe(true)

    claude({ ...elicit, session_id: 'session-b', message: 'Allow this?' })

    expect(pane.state.claudeActiveSessionCronPaneKeys.has(PANE_KEY)).toBe(false)
    expect(pane.state.claudeSessionOwnerByPaneKey.get(PANE_KEY)).toBe('session-b')
  })
})

// A replacement session is the only evidence Quirky gets for the exits Claude emits no terminating
// hook for (/clear, relaunch, resume). See PLAN-STA-4612 §4.1.
describe('Claude session replacement voids the replaced session claims', () => {
  const SESSION_A = 'session-a'
  const SESSION_B = 'session-b'
  const crons = { session_crons: [{ id: 'cron-1' }] }
  const stop = (session_id: string, extra: Record<string, unknown> = {}) =>
    send({ hook_event_name: 'Stop', session_id, ...extra })
  const cronGate = () => pane.state.claudeActiveSessionCronPaneKeys.has(PANE_KEY)
  const owner = () => pane.state.claudeSessionOwnerByPaneKey.get(PANE_KEY)
  const roster = () => pane.state.claudeSubagentRosterByPaneKey.get(PANE_KEY)

  it('voids a session cron gate held by the previous session', () => {
    stop(SESSION_A, crons)
    expect(cronGate()).toBe(true)

    const replaced = stop(SESSION_B)

    expect(cronGate()).toBe(false)
    expect(replaced?.payload.state).toBe('done')
  })

  it('voids a one-shot subagent the previous session was still running', () => {
    send({ ...prompt('go'), session_id: SESSION_A })
    send({
      hook_event_name: 'SubagentStart',
      session_id: SESSION_A,
      agent_id: 'achild-0000000000000001'
    })
    expect(roster()?.size).toBe(1)

    const replaced = stop(SESSION_B)

    expect(pane.state.claudeSubagentRosterByPaneKey.has(PANE_KEY)).toBe(false)
    expect(replaced?.payload.state).toBe('done')
    expect(replaced?.payload.subagents ?? []).toEqual([])
  })

  it('keeps a confirmed teammate across the replacement — a lead swap cannot end an in-process teammate', () => {
    const teammate = {
      hook_event_name: 'SubagentStart',
      session_id: SESSION_A,
      agent_id: 'arev-0000000000000001',
      agent_type: 'rev'
    }
    // Anchor the owning session on a LEAD event first. Subagent/teammate events branch out of
    // normalizeClaudeEvent before the void ever runs, so without this the replacement below finds
    // no previous owner, returns early, and the assertion certifies a guard it never exercised.
    send({ ...prompt('spin up the team'), session_id: SESSION_A })
    send(teammate)
    send({ hook_event_name: 'TeammateIdle', session_id: SESSION_A, teammate_name: 'rev' })
    send(teammate)
    expect(roster()?.get(teammate.agent_id)).toMatchObject({
      confirmedTeammate: true,
      state: 'working'
    })
    expect(owner()).toBe(SESSION_A)

    stop(SESSION_B)

    // The replacement really happened, so the surviving row below is the guard's doing.
    expect(owner()).toBe(SESSION_B)
    expect(roster()?.get(teammate.agent_id)?.state).toBe('working')
  })

  it('KEEPS a running background-shell gate across the replacement', () => {
    // /clear keeps the Claude process alive, so a background shell can outlive the conversation and
    // the previous inventory is positive evidence it was running. Retiring it here would decide the
    // open live-shell product question inside this change. See PLAN-STA-4612 §6.3.
    stop(SESSION_A, { background_tasks: [{ type: 'bash', status: 'running', id: 'bash_1' }] })
    expect(pane.state.claudeRunningNonAgentTaskPaneKeys.has(PANE_KEY)).toBe(true)

    const replaced = send({ hook_event_name: 'PostToolUse', session_id: SESSION_B })

    expect(pane.state.claudeRunningNonAgentTaskPaneKeys.has(PANE_KEY)).toBe(true)
    expect(replaced?.payload.state).toBe('working')
  })

  it('voids nothing when the session id is unchanged', () => {
    stop(SESSION_A, crons)
    const same = stop(SESSION_A, crons)

    expect(cronGate()).toBe(true)
    expect(same?.payload.state).toBe('working')
  })

  it('voids nothing when a CHILD event carries a foreign session id', () => {
    // Claude has no equivalent of the Codex child-session guard, so a child payload's own
    // session_id reaches the same extraction path as the lead's.
    stop(SESSION_A, crons)
    send({
      hook_event_name: 'PostToolUse',
      session_id: 'child-session',
      agent_id: 'achild-0000000000000009'
    })

    expect(cronGate()).toBe(true)
    expect(owner()).toBe(SESSION_A)
  })

  it('voids nothing when the event carries no session id', () => {
    stop(SESSION_A, crons)
    stop('')

    expect(cronGate()).toBe(true)
    expect(owner()).toBe(SESSION_A)
  })

  it('does not anchor an ignored compact SessionStart', () => {
    stop(SESSION_A, crons)
    expect(
      send({ hook_event_name: 'SessionStart', session_id: SESSION_B, source: 'compact' })
    ).toBeNull()

    stop(SESSION_B)

    expect(cronGate()).toBe(false)
  })

  it('leaves the lead-state record to the incoming fold rather than deleting it', () => {
    stop(SESSION_A)
    send({ ...prompt('new conversation'), session_id: SESSION_B })

    expect(pane.state.claudeLeadStateByPaneKey.get(PANE_KEY)?.state).toBe('working')
  })
})

describe('Claude hook roster retention', () => {
  it.each([
    ['malformed lifecycle events', 'malformed', { hook_event_name: 'TeammateIdle' }],
    [
      'unknown child endings',
      'unknown-stop',
      { hook_event_name: 'SubagentStop', agent_id: 'a0000000000000001' }
    ]
  ])('does not retain rosters for %s across unique panes', (_label, tab, payload) => {
    for (let index = 0; index <= MAX_AGENT_HOOK_STATUS_CACHE_PANES; index += 1) {
      const paneKey = makePaneKey(`${tab}-${index}`, '11111111-1111-4111-8111-111111111111')
      expect(hookPane('claude', pane.state, paneKey).post(payload)).toBeNull()
    }

    expect(pane.state.lastStatusByPaneKey.size).toBe(0)
    expect(pane.state.claudeSubagentRosterByPaneKey.size).toBe(0)
  })

  it('preserves ordinary teammate lifecycle updates', () => {
    const id = 'areviewer-6d3cb5b52120b7bf'
    send(prompt('spawn reviewer'))
    send({ hook_event_name: 'Stop', background_tasks: [] })

    const started = claude({
      hook_event_name: 'SubagentStart',
      agent_id: id,
      agent_type: 'security-reviewer'
    })
    expect(started?.subagents).toEqual([expect.objectContaining({ id, state: 'working' })])

    const idled = claude({ hook_event_name: 'TeammateIdle', teammate_name: 'reviewer' })
    expect(idled?.state).toBe('done')
    expect(idled?.subagents).toEqual([expect.objectContaining({ id, state: 'idle' })])
    expect(pane.state.claudeSubagentRosterByPaneKey.size).toBe(1)
  })
})
