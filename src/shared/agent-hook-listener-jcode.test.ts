import { beforeEach, describe, expect, it } from 'vitest'
import { hookPane } from './agent-hook-listener-test-harness'

// Payloads below are jcode 0.87.1's own `JCODE_HOOK_PAYLOAD` objects, captured by
// pointing every `[hooks]` entry at a logging script; see
// docs/reference/jcode-hook-events.md.
let pane: ReturnType<typeof hookPane>

const ingest = (payload: Record<string, unknown>) =>
  pane.post({ hook_event_name: payload.event, ...payload })
const model = 'claude-haiku-4-5'
const turnStart = (session_id: string) => ({
  event: 'turn_start',
  session_id,
  model,
  source: 'chat'
})
const toolEvent = (event: string, session_id: string, tool_name: string, tool_input?: string) => ({
  event,
  session_id,
  tool_name,
  ...(tool_input === undefined ? {} : { tool_input })
})

describe('shared agent-hook-listener: jcode', () => {
  beforeEach(() => {
    pane = hookPane('jcode')
  })

  it('maps turn_start to working before any tool has run', () => {
    const event = ingest(turnStart('session_jc_1'))
    expect(event?.payload).toMatchObject({
      agentType: 'jcode',
      state: 'working',
      model
    })
    expect(event?.payload?.toolName).toBeUndefined()
  })

  it('reports the live tool from pre_tool, before the tool has finished', () => {
    const event = ingest(
      toolEvent(
        'pre_tool',
        'session_jc_1',
        'read',
        '{"file_path":"sample.txt","intent":"Read sample.txt to get its contents"}'
      )
    )
    expect(event?.payload).toMatchObject({
      agentType: 'jcode',
      state: 'working',
      toolName: 'read',
      toolInput: 'sample.txt'
    })
  })

  it('falls back to the tool intent when no tool-specific key matches', () => {
    const event = ingest(
      toolEvent(
        'pre_tool',
        'session_jc_1',
        'swarm',
        '{"action":"status","intent":"Check on the workers"}'
      )
    )
    expect(event?.payload).toMatchObject({ toolName: 'swarm', toolInput: 'Check on the workers' })
  })

  it('keeps the pre_tool input visible when post_tool reports completion', () => {
    ingest(
      toolEvent(
        'pre_tool',
        'session_jc_1',
        'bash',
        '{"command":"pnpm test","intent":"Run the suite"}'
      )
    )
    const event = ingest({
      event: 'post_tool',
      session_id: 'session_jc_1',
      tool_name: 'bash',
      status: 'ok',
      duration_ms: '9',
      output_bytes: '137'
    })
    expect(event?.payload).toMatchObject({
      state: 'working',
      toolName: 'bash',
      toolInput: 'pnpm test'
    })
  })

  it('maps a pending request_permission to waiting with the full question', () => {
    const event = ingest(
      toolEvent(
        'pre_tool',
        'session_jc_2',
        'request_permission',
        '{"action":"delete the staging bucket","reason":"Why this needs approval"}'
      )
    )
    expect(event?.payload).toMatchObject({
      agentType: 'jcode',
      state: 'waiting',
      toolName: 'request_permission'
    })
    expect(JSON.parse(event?.payload?.interactivePrompt ?? '{}')).toMatchObject({
      action: 'delete the staging bucket'
    })
  })

  it('does not re-open a question on post_tool, which fires after the answer', () => {
    const event = ingest({
      ...toolEvent('post_tool', 'session_jc_2', 'request_permission'),
      status: 'ok'
    })
    expect(event?.payload).toMatchObject({ state: 'working' })
  })

  it('leaves unrelated tool names working even when they read like a question', () => {
    const event = ingest(
      toolEvent(
        'pre_tool',
        'session_jc_2',
        'conversation_search',
        '{"query":"what did we confirm about the ask flow"}'
      )
    )
    expect(event?.payload).toMatchObject({ state: 'working', toolName: 'conversation_search' })
  })

  it('maps turn_end to done with the last assistant text', () => {
    const event = ingest({
      event: 'turn_end',
      session_id: 'session_jc_3',
      status: 'ok',
      duration_ms: '6868',
      model: 'claude-haiku-4-5',
      last_assistant_text: 'Done.'
    })
    expect(event?.payload).toMatchObject({
      agentType: 'jcode',
      state: 'done',
      lastAssistantMessage: 'Done.'
    })
  })

  it('surfaces the turn error instead of a stale reply when a turn fails', () => {
    const event = ingest({
      event: 'turn_end',
      session_id: 'session_jc_3',
      status: 'error',
      model: 'claude-haiku-4-5',
      error: 'Anthropic API error (503 Service Unavailable)'
    })
    expect(event?.payload).toMatchObject({
      state: 'done',
      lastAssistantMessage: 'Anthropic API error (503 Service Unavailable)'
    })
  })

  it('keeps the finished turn detail a completion notification needs', () => {
    // Why: the desktop banner only fires when the done row carries a reply, a tool
    // name, or a tool input (hasAgentNotificationDetail). A turn that ends with no
    // assistant prose must therefore still carry its last tool.
    ingest(turnStart('session_jc_6'))
    ingest(
      toolEvent(
        'pre_tool',
        'session_jc_6',
        'write',
        '{"file_path":"SUMMARY.md","content":"# Summary"}'
      )
    )
    const event = ingest({
      event: 'turn_end',
      session_id: 'session_jc_6',
      status: 'ok',
      duration_ms: '18000'
    })
    expect(event?.payload).toMatchObject({ state: 'done', toolName: 'write' })
  })

  it('clears the previous turn tool when a new turn starts', () => {
    ingest(toolEvent('pre_tool', 'session_jc_4', 'bash', '{"command":"pnpm lint"}'))
    const event = ingest(turnStart('session_jc_4'))
    expect(event?.payload?.toolName).toBeUndefined()
    expect(event?.payload?.toolInput).toBeUndefined()
  })

  it('treats session_start as identity-only (no status row)', () => {
    const event = ingest({
      event: 'session_start',
      session_id: 'session_jc_5',
      model: 'claude-haiku-4-5',
      source: 'create'
    })
    expect(event?.payload).toMatchObject({ agentType: 'jcode', state: 'done' })
    expect(event?.providerSession).toEqual({ key: 'session_id', id: 'session_jc_5' })
  })

  it('reads the lifecycle point from jcode\u2019s own `event` key', () => {
    // Why this matters: the managed script posts JCODE_HOOK_PAYLOAD verbatim through
    // the shared hook transport, so nothing re-states the event as a form field —
    // jcode names it `event`, and the listener has to accept that.
    const event = pane.post({ event: 'turn_start', session_id: 'session_jc_7', model })
    expect(event?.payload).toMatchObject({ agentType: 'jcode', state: 'working' })
  })

  it('does not count a direct jcode prompt without journal evidence as explicit', () => {
    // Why: regression — a prompt field on a hook event has no journal backing, so
    // it must not set hasExplicitPrompt.
    const event = ingest({
      event: 'post_tool',
      tool_name: 'read',
      prompt: 'fix the bug'
    })
    expect(event?.payload).toMatchObject({ agentType: 'jcode', state: 'working' })
    expect(event?.hasExplicitPrompt).toBeFalsy()
  })
})
