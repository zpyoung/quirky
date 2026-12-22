import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentHookSource } from './agent-hook-relay'
import { hookPane, PANE_KEY } from './agent-hook-listener-test-harness'

const hook = (hook_event_name: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name,
  ...extra
})

/** One vendor's pane, posting by event name. */
function vendor(source: AgentHookSource) {
  const pane = hookPane(source)
  return {
    ...pane,
    send: (name: string, extra?: Record<string, unknown>) => pane.post(hook(name, extra)),
    take: (name: string, extra?: Record<string, unknown>) => pane.accept(hook(name, extra))
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('shared agent-hook-listener', () => {
  it('lands a resumed Kimi SessionStart as an idle boundary carrying its session', () => {
    const { send } = vendor('kimi')
    const sessionStart = (source: string) =>
      send('SessionStart', { session_id: 'session_abc', source })

    const resumed = sessionStart('resume')
    expect(resumed?.payload).toMatchObject({
      agentType: 'kimi',
      state: 'done',
      sessionBoundary: true
    })
    expect(resumed?.providerSession).toMatchObject({ key: 'session_id', id: 'session_abc' })
    expect(sessionStart('startup')).toBeNull()
  })

  it('normalizes Devin documented lifecycle events', () => {
    const { send } = vendor('devin')
    const started = send('SessionStart', { source: 'resume' })
    const compacted = send('PostCompaction', { summary: 'trimmed' })
    const ended = send('SessionEnd', { reason: 'complete' })

    // Why: SessionStart fires when the TUI opens/resumes while still idle.
    // It must not create a visible "working" row before the user submits a prompt.
    expect(started).toBeNull()
    expect(compacted?.payload).toMatchObject({ agentType: 'devin', state: 'working' })
    expect(ended?.payload).toMatchObject({ agentType: 'devin', state: 'done' })
  })

  it('normalizes Kimi Code Claude-compatible lifecycle events as kimi status', () => {
    const { send } = vendor('kimi')
    const session = { session_id: 'session_abc' }
    const submitted = send('UserPromptSubmit', {
      ...session,
      cwd: '/repo',
      // Kimi sends the prompt as a content-block array, not a bare string.
      prompt: [{ type: 'text', text: 'list the files here' }]
    })
    const tool = send('PreToolUse', {
      ...session,
      tool_name: 'Bash',
      tool_input: { command: 'ls' }
    })
    const waiting = send('PermissionRequest', session)
    const stopped = send('Stop', session)

    expect(submitted?.payload).toMatchObject({
      agentType: 'kimi',
      state: 'working',
      prompt: 'list the files here'
    })
    expect(tool?.payload).toMatchObject({ agentType: 'kimi', state: 'working', toolName: 'Bash' })
    expect(waiting?.payload).toMatchObject({ agentType: 'kimi', state: 'waiting' })
    expect(stopped?.payload).toMatchObject({ agentType: 'kimi', state: 'done' })
    // The Claude-shaped session_id is captured for provider-session resume.
    expect(stopped?.providerSession).toMatchObject({ key: 'session_id', id: 'session_abc' })
  })

  // Why: Kimi shares Claude-compatible compact/harness hooks; cover the same sticky-working
  // guards so a Kimi-only regression cannot slip past the Claude-only tests (issue #11352).
  it('ignores harness-injected UserPromptSubmit for Kimi', () => {
    const { send } = vendor('kimi')
    send('UserPromptSubmit', { prompt: [{ type: 'text', text: 'list the files here' }] })
    const harness = send('UserPromptSubmit', {
      prompt:
        'This session is being continued from a previous conversation that ran out of context.'
    })
    expect(harness).toBeNull()
    const tool = send('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } })
    expect(tool?.payload).toMatchObject({
      state: 'working',
      prompt: 'list the files here',
      agentType: 'kimi'
    })
  })

  it('ignores unproven Kimi compact lifecycle events', () => {
    const { take, state } = vendor('kimi')

    expect(take('PreCompact', { trigger: 'manual' })).toBeNull()
    expect(take('PostCompact', { trigger: 'manual' })).toBeNull()
    expect(state.lastStatusByPaneKey.has(PANE_KEY)).toBe(false)
  })

  it('normalizes MiMo Code OpenCode-compatible lifecycle events as mimo-code status', () => {
    const { send } = vendor('mimo-code')
    const session = { sessionID: 'mimo-session' }
    const message = send('MessagePart', {
      ...session,
      messageID: 'message-1',
      role: 'user',
      text: 'ship the fix'
    })
    const tool = send('SessionBusy', session)
    const idle = send('SessionIdle', session)
    const sessionStart = send('SessionStart', session)

    expect(message?.payload).toMatchObject({
      agentType: 'mimo-code',
      state: 'working',
      prompt: 'ship the fix'
    })
    expect(message?.promptInteractionKey).toBe('mimo-code-message-message-1')
    expect(message?.providerSession).toMatchObject({ key: 'session_id', id: 'mimo-session' })
    expect(tool?.payload).toMatchObject({ agentType: 'mimo-code', state: 'working' })
    expect(idle?.payload).toMatchObject({ agentType: 'mimo-code', state: 'done' })
    expect(sessionStart).toBeNull()
  })

  it('maps Kimi AskUserQuestion PreToolUse to waiting, then back to working on answer', () => {
    const { send } = vendor('kimi')
    const call = { session_id: 'session_abc', tool_name: 'AskUserQuestion' }
    const question = send('PreToolUse', {
      ...call,
      tool_input: {
        questions: [
          {
            question: 'Which region should I deploy to?',
            options: [{ label: 'us-east', description: 'US East' }]
          }
        ]
      }
    })
    const answered = send('PostToolUse', { ...call, tool_response: { selected: ['us-east'] } })

    const card = { agentType: 'kimi', toolName: 'AskUserQuestion' }
    expect(question?.payload).toMatchObject({ ...card, state: 'waiting' })
    expect(answered?.payload).toMatchObject({ ...card, state: 'working' })
  })

  // Why: Muse emits Claude-compatible hook payloads (captured from muse 1.3.0 hook stdin);
  // normalize but attribute to Muse, including the Stop `last_assistant_message`.
  it('normalizes Muse Claude-compatible lifecycle events as muse status', () => {
    const base = {
      session_id: '01a0caa3-0e77-7d41-bad7-46283a45633d',
      turn_id: '2c040170-d894-4268-ad7b-1b2f9bf2e2e2',
      cwd: '/tmp/ws',
      transcript_path: null,
      model: 'muse-spark-1.3',
      permission_mode: 'default',
      model_provider: 'meta'
    }
    // Why: this id is a real capture; keep the lookup off the developer's own Muse sessions.
    vi.stubEnv('XDG_DATA_HOME', '/tmp/quirky-muse-vendors-test-no-data')
    const { take } = vendor('muse')
    const bash = { tool_name: 'bash', tool_input: { command: 'ls -la' } }
    const call = { ...base, ...bash, tool_use_id: 'call_1' }
    const submitted = take('UserPromptSubmit', { ...base, prompt: 'say hi again' })
    take('PreToolUse', call)
    // Why: auto-approved tools also emit PermissionRequest, so only Notification means a prompt.
    const permissionRequest = take('PermissionRequest', { ...base, ...bash })
    const waiting = take('Notification', {
      ...base,
      notification_type: 'permission_prompt',
      title: 'ws — waiting for approval',
      message: 'bash wants to run'
    })
    const approved = take('PostToolUse', call)
    const stopped = take('Stop', {
      ...base,
      stop_hook_active: false,
      last_assistant_message: 'echo: say hi again'
    })

    expect(submitted?.payload).toMatchObject({
      agentType: 'muse',
      state: 'working',
      prompt: 'say hi again'
    })
    expect(permissionRequest).toBeNull()
    expect(waiting?.payload).toMatchObject({
      agentType: 'muse',
      state: 'waiting',
      toolName: 'bash',
      interactivePrompt: JSON.stringify({ approval: { tool: 'bash', summary: 'ls -la' } })
    })
    expect(approved?.payload.state).toBe('working')
    expect(approved?.payload.interactivePrompt).toBeUndefined()
    expect(stopped?.payload).toMatchObject({
      agentType: 'muse',
      state: 'done',
      lastAssistantMessage: 'echo: say hi again'
    })
    // The Claude-shaped session_id is captured for provider-session resume.
    expect(stopped?.providerSession).toMatchObject({ key: 'session_id', id: base.session_id })
  })

  it.each(['AskUserQuestion', 'request_user_input'])(
    'keeps Muse %s pending until answered',
    (tool_name) => {
      const { take } = vendor('muse')
      const toolInput = { questions: [{ question: 'Which color?', options: [{ label: 'Blue' }] }] }
      const call = { tool_name, tool_input: toolInput }
      expect(take('PreToolUse', call)?.payload).toMatchObject({
        agentType: 'muse',
        state: 'waiting',
        interactivePrompt: JSON.stringify(toolInput)
      })
      const answered = take('PostToolUse', { ...call, tool_response: 'Blue' })
      expect(answered?.payload.state).toBe('working')
      expect(answered?.payload.interactivePrompt).toBeUndefined()
    }
  )
})
