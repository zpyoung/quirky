import { beforeEach, describe, expect, it } from 'vitest'
import { createHookListenerState, type HookListenerState } from '../listener-state'
import { hookPane, SCRIPT_ENVELOPE } from '../../agent-hook-listener-test-harness'
import { normalizeHermesEvent } from './hermes-events'

let state: HookListenerState

beforeEach(() => {
  state = createHookListenerState()
})

const normalize = (eventName: string, payload: Record<string, unknown> = {}) =>
  normalizeHermesEvent(state, eventName, '', 'pane-1', payload)

describe('normalizeHermesEvent', () => {
  // Hermes fires `on_session_start` when a session is opened, switched or reset — never for a
  // turn (`pre_llm_call` carries the user message). Mapping it to `working` parked a freshly
  // launched pane in a fresh `working` row for the whole 30-minute staleness window, so
  // `terminal wait --for tui-idle` timed out against an idle composer.
  it('lands session start as an idle session boundary, not a running turn', () => {
    expect(normalize('on_session_start', { session_id: 's1' })).toMatchObject({
      state: 'done',
      sessionBoundary: true
    })
  })

  it.each(['post_llm_call', 'on_session_end', 'on_session_finalize'])(
    'flags only session start as a boundary, so a turn-end %s done cannot claim one',
    (eventName) => {
      const parsed = normalize(eventName, { session_id: 's1' })
      expect(parsed).toMatchObject({ state: 'done' })
      expect(parsed?.sessionBoundary).toBeUndefined()
    }
  )

  it.each([
    ['pre_llm_call', { user_message: 'hi' }, 'working'],
    ['pre_tool_call', { tool_name: 'terminal' }, 'working'],
    ['pre_approval_request', { command: 'rm' }, 'waiting']
  ])('keeps the state the plugin reports for %s', (eventName, payload, expected) => {
    expect(normalize(eventName, payload)).toMatchObject({ state: expected })
  })

  it.each(['subagent_stop', 'post_api_request'])(
    'ignores the %s event Quirky does not subscribe to',
    (eventName) => {
      expect(normalize(eventName)).toBeNull()
    }
  )

  it('drops delegate_task child lifecycle hooks so a child cannot end or reopen the root turn', () => {
    for (const eventName of [
      'on_session_start',
      'on_session_end',
      'pre_llm_call',
      'post_llm_call'
    ]) {
      expect(normalize(eventName, { session_id: 'child', platform: 'subagent' })).toBeNull()
    }
    expect(normalize('post_llm_call', { session_id: 'root', platform: 'cli' })).toMatchObject({
      state: 'done'
    })
  })
})

describe('Hermes post-turn background review', () => {
  const parent = { session_id: 'local-parent' }

  it('ignores review-fork tool hooks after the turn ended until the next turn starts', () => {
    const memory = { ...parent, tool_name: 'memory' }
    normalize('pre_llm_call', parent)
    normalize('post_llm_call', parent)
    normalize('on_session_end', parent)
    expect(normalize('pre_tool_call', memory)).toBeNull()
    expect(normalize('post_tool_call', memory)).toBeNull()
    expect(normalize('pre_approval_request', { command: 'rm' })).toMatchObject({
      state: 'waiting'
    })

    normalize('pre_llm_call', parent)
    expect(normalize('pre_tool_call', { ...parent, tool_name: 'terminal' })).toMatchObject({
      state: 'working',
      toolName: 'terminal'
    })
  })

  it("keeps admitting the parent's tools after a delegate_task child's turn ends", () => {
    const child = { session_id: '20261024_child', platform: 'subagent' }
    normalize('pre_llm_call', parent)
    normalize('pre_tool_call', { ...parent, tool_name: 'delegate_task' })
    for (const eventName of [
      'on_session_start',
      'pre_llm_call',
      'post_llm_call',
      'on_session_end'
    ]) {
      normalize(eventName, child)
    }
    expect(normalize('pre_tool_call', { ...parent, tool_name: 'read_file' })).toMatchObject({
      state: 'working',
      toolName: 'read_file'
    })
  })
})

// Hermes' smart-approval guardian fires approval hooks while no person is asked.
it('only marks waiting for approvals that reach a person', () => {
  const send = (eventName: string, payload: Record<string, unknown> = {}) =>
    normalize(eventName, { hook_event_name: eventName, session_id: 's1', ...payload })
  const approval = { command: 'rm -rf build', session_key: 's1' }
  const smart = { ...approval, surface: 'smart' }
  const cli = { ...approval, surface: 'cli' }

  send('pre_llm_call', { platform: 'cli', user_message: 'clean up' })
  expect(send('pre_approval_request', smart)).toBeNull()
  expect(send('post_approval_response', { ...smart, choice: 'smart_approve' })).toBeNull()

  // A smart escalate fires no smart post; the human-surface request follows.
  expect(send('pre_approval_request', smart)).toBeNull()
  expect(send('pre_approval_request', cli)).toMatchObject({ state: 'waiting' })
  expect(send('post_approval_response', { ...cli, choice: 'once' })).toMatchObject({
    state: 'working'
  })
})

describe('Hermes hooks through the shared listener', () => {
  let pane: ReturnType<typeof hookPane>

  beforeEach(() => {
    pane = hookPane('hermes')
  })

  const row = (hook_event_name: string, extra: Record<string, unknown> = {}) =>
    pane.post({ hook_event_name, ...extra })?.payload

  it('normalizes Hermes pre_llm_call to a working turn with prompt text', () => {
    const event = pane.post(
      { hook_event_name: 'pre_llm_call', user_message: 'ship the Hermes support' },
      SCRIPT_ENVELOPE
    )
    expect(event?.payload).toMatchObject({
      state: 'working',
      prompt: 'ship the Hermes support',
      agentType: 'hermes'
    })
  })

  it('takes the Hermes resume session only from root hooks, keeping helper sessions for admission', () => {
    const post = (payload: Record<string, unknown>) =>
      pane.post({ session_id: 'helper-1', ...payload }, SCRIPT_ENVELOPE)
    expect(
      post({ hook_event_name: 'pre_llm_call', platform: 'cli', user_message: 'go' })
        ?.providerSession?.id
    ).toBe('helper-1')
    const tool = post({ hook_event_name: 'pre_tool_call', tool_name: 'terminal' })
    expect(tool?.providerSession).toBeUndefined()
    expect(tool?.statusAdmissionSession).toBe('helper-1')
  })

  it('normalizes Hermes tool calls and approval hooks', () => {
    row('pre_llm_call', { user_message: 'run tests' })
    expect(
      row('pre_tool_call', { tool_name: 'terminal', args: { command: 'pnpm test' } })
    ).toMatchObject({
      state: 'working',
      toolName: 'terminal',
      toolInput: 'pnpm test',
      prompt: 'run tests'
    })

    expect(
      row('pre_approval_request', {
        command: 'rm -rf build',
        description: 'Remove stale build output'
      })
    ).toMatchObject({ state: 'waiting', toolName: 'approval', toolInput: 'rm -rf build' })
  })

  it.each([
    ['execute_code', { code: 'print("ok")' }, 'print("ok")'],
    ['custom_plugin_tool', { query: 'agent hooks' }, 'agent hooks']
  ])('previews the %s tool argument', (tool_name, args, toolInput) => {
    expect(row('pre_tool_call', { tool_name, args })).toMatchObject({
      toolName: tool_name,
      toolInput
    })
  })

  it('normalizes Hermes post_llm_call to done with assistant text', () => {
    row('pre_llm_call', { user_message: 'summarize' })
    expect(row('post_llm_call', { assistant_response: 'Hermes is wired up.' })).toMatchObject({
      state: 'done',
      prompt: 'summarize',
      lastAssistantMessage: 'Hermes is wired up.'
    })
  })
})
