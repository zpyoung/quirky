import { beforeEach, describe, expect, it } from 'vitest'
import { hookPane } from '../../agent-hook-listener-test-harness'

// Payload shape copied from a live run of @deepseek-ai/dsh-hooks-claude-code 0.1.5-rc.3
// mounted through $DSH_HOME/cordis.patch.yml: `session_id`, an always-empty
// `transcript_path`, `cwd`, `hook_event_name`, plus the per-event fields.
const SESSION_ID = '9478e2d8-29bc-4009-ab32-657efa2bd763'
const CHILD_SESSION_ID = 'b1c4fb80-4f12-4a6f-9a68-7c0d5f0f5a12'

const base = { transcript_path: '', cwd: '/tmp/ws', session_id: SESSION_ID }

describe('normalizeDshEvent', () => {
  let pane: ReturnType<typeof hookPane>

  beforeEach(() => {
    pane = hookPane('dsh')
  })

  const send = (name: string, extra: Record<string, unknown> = {}) =>
    pane.accept({ ...base, hook_event_name: name, ...extra })
  const submit = (prompt: string) => send('UserPromptSubmit', { prompt })
  const stop = () => send('Stop', { stop_hook_active: false })

  it('reports a prompt as working and a stop as done', () => {
    expect(submit('fix the flaky test')?.payload).toMatchObject({
      state: 'working',
      agentType: 'dsh',
      prompt: 'fix the flaky test'
    })

    // The prompt is carried across the turn so a finished row still names the work.
    expect(stop()?.payload).toMatchObject({ state: 'done', prompt: 'fix the flaky test' })
  })

  it('lands an idle row on SessionStart', () => {
    expect(send('SessionStart', { source: 'startup' })?.payload).toMatchObject({
      state: 'done',
      agentType: 'dsh',
      sessionBoundary: true
    })
    expect(stop()?.payload.sessionBoundary).toBeUndefined()
  })

  it('treats an ordinary tool as working and surfaces its name', () => {
    submit('read the readme')
    const pre = send('PreToolUse', {
      tool_name: 'read',
      tool_input: { path: 'README.md' },
      tool_use_id: 'call-1'
    })
    expect(pre?.payload).toMatchObject({ state: 'working', toolName: 'read' })
  })

  it('reports ask_user_question as waiting and its answer as working again', () => {
    submit('pick a colour')
    const call = { tool_name: 'ask_user_question', tool_use_id: 'call-2' }
    const asked = send('PreToolUse', {
      ...call,
      tool_input: {
        questions: [{ header: 'Colour', question: 'Which one?', options: [{ label: 'Blue' }] }]
      }
    })
    // Why this matters: DSH's bridge has no Notification/PermissionRequest event, so the
    // ask-the-user tool is the only structured signal that a pane needs the user.
    expect(asked?.payload.state).toBe('waiting')
    expect(asked?.payload.interactivePrompt).toContain('Which one?')

    expect(send('PostToolUse', { ...call, tool_response: 'Blue' })?.payload.state).toBe('working')
  })

  it('ignores subagent lifecycle events', () => {
    submit('delegate this')
    expect(send('Stop')?.payload.state).toBe('done')

    // The bridge stamps the CHILD's session id and a constant `general-purpose` agent_type
    // on both subagent events, so a child that outlives the lead's Stop would otherwise
    // flip the finished pane back to working (the Muse regression in #22216).
    for (const name of ['SubagentStart', 'SubagentStop']) {
      expect(
        send(name, {
          session_id: CHILD_SESSION_ID,
          agent_id: 'agent-7',
          agent_type: 'general-purpose'
        })
      ).toBeNull()
    }
  })
})
