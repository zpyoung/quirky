import { beforeEach, describe, expect, it } from 'vitest'
import { hookPane, SCRIPT_ENVELOPE } from './agent-hook-listener-test-harness'

let pane: ReturnType<typeof hookPane>

beforeEach(() => {
  pane = hookPane('claude')
})

const row = (payload: Record<string, unknown>) => pane.post(payload)?.payload
const tool = (
  hook_event_name: string,
  tool_name: string,
  tool_input?: unknown,
  extra: Record<string, unknown> = {}
) =>
  row({
    hook_event_name,
    tool_name,
    ...(tool_input === undefined ? {} : { tool_input }),
    ...extra
  })
const pick = (...options: string[]) => ({ questions: [{ question: 'Pick', options }] })

describe('shared agent-hook-listener', () => {
  it.each([0, 1, 2, 3])(
    'normalizes %i leading Cursor BOMs to a working state (#21421)',
    (count) => {
      const body = '{"hook_event_name":"beforeSubmitPrompt","prompt":"Synthetic Cursor prompt"}'
      const event = hookPane('cursor').post(`${'\uFEFF'.repeat(count)}${body}`)

      expect(event?.payload).toMatchObject({
        agentType: 'cursor',
        state: 'working',
        prompt: 'Synthetic Cursor prompt'
      })
      expect(event?.hookEventName).toBe('beforeSubmitPrompt')
    }
  )

  // Only contiguous leading BOMs are transport framing; misplaced BOMs remain invalid JSON.
  it('still rejects malformed JSON after leading BOMs are removed', () => {
    const bom = '\uFEFF'
    const body = '{"hook_event_name":"beforeSubmitPrompt"}'
    for (const payload of [
      `${bom}${bom}not json`,
      ` ${bom}${body}`,
      `{"hook_event_name"${bom}:"beforeSubmitPrompt"}`
    ]) {
      expect(hookPane('cursor').post(payload)).toBeNull()
    }
  })

  it('normalizes Gemini BeforeTool to working with tool fields', () => {
    const event = hookPane('gemini').post(
      {
        hook_event_name: 'BeforeTool',
        tool_name: 'read_file',
        args: { file_path: 'src/index.ts' }
      },
      SCRIPT_ENVELOPE
    )

    expect(event?.payload).toMatchObject({
      state: 'working',
      agentType: 'gemini',
      toolName: 'read_file',
      toolInput: 'src/index.ts'
    })
  })

  it('captures the full AskUserQuestion tool input as interactivePrompt (untruncated)', () => {
    const questions = {
      questions: Array.from({ length: 4 }, (_, i) => ({
        question: `Question ${i} ${'detail '.repeat(40)}`,
        options: ['option one', 'option two', 'option three']
      }))
    }
    const event = tool('PreToolUse', 'AskUserQuestion', questions)

    // Why: the auto-allowed AskUserQuestion PreToolUse is a human-input boundary,
    // so it must read as waiting (amber attention) rather than a working spinner.
    expect(event).toMatchObject({ state: 'waiting', toolName: 'AskUserQuestion' })
    const expected = JSON.stringify(questions)
    expect(event?.interactivePrompt).toBe(expected)
    // Why: must NOT be truncated to the 160-char toolInput preview cap.
    expect(expected.length).toBeGreaterThan(200)
  })

  it('maps Claude AskUserQuestion PreToolUse to waiting, then back to working on answer', () => {
    const question = tool('PreToolUse', 'AskUserQuestion', pick('a', 'b'))
    const answered = tool('PostToolUse', 'AskUserQuestion', undefined, {
      tool_response: { selected: ['a'] }
    })

    const card = { agentType: 'claude', toolName: 'AskUserQuestion' }
    expect(question).toMatchObject({ ...card, state: 'waiting' })
    expect(answered).toMatchObject({ ...card, state: 'working' })
  })

  it.each([
    ['Bash', { command: 'ls' }],
    ['Edit', { file_path: '/tmp/x.ts' }]
  ])('keeps a normal Claude %s call working with no interactivePrompt', (name, input) => {
    const event = tool('PreToolUse', name, input)
    expect(event).toMatchObject({ state: 'working', toolName: name })
    expect(event?.interactivePrompt).toBeUndefined()
  })

  it.each([
    ['claude', 'Bash', 'tool_input', 'rm -rf build'],
    ['codex', 'shell', 'input', 'git push --force']
  ] as const)(
    'captures an approval envelope for a %s PermissionRequest',
    (source, name, inputKey, command) => {
      const event = hookPane(source).post({
        hook_event_name: 'PermissionRequest',
        tool_name: name,
        [inputKey]: { command }
      })
      expect(event?.payload.interactivePrompt).toBe(
        JSON.stringify({
          approval: { tool: name, summary: command, ...(name === 'Bash' ? { command } : {}) }
        })
      )
    }
  )

  it('retains the complete Bash permission separately from the clipped status preview', () => {
    const command = `printf '%s' '${'a'.repeat(240)}'`
    const event = tool('PermissionRequest', 'Bash', { command })
    expect(event?.toolInput?.length).toBeLessThan(command.length)
    expect(JSON.parse(event?.interactivePrompt ?? '{}')).toEqual({
      approval: { tool: 'Bash', summary: `${command.slice(0, 200)}…`, command }
    })
  })

  it('clears interactivePrompt on the next tool event after AskUserQuestion', () => {
    tool('PreToolUse', 'AskUserQuestion', pick('a'))
    const next = tool('PreToolUse', 'Bash', { command: 'ls' })
    expect(next).toMatchObject({ toolName: 'Bash', toolInput: 'ls' })
    expect(next?.interactivePrompt).toBeUndefined()
  })

  it('keeps AskUserQuestion visible through a late parallel sibling completion', () => {
    const questions = pick('a', 'b')
    const asked = { tool_use_id: 'tool-question' }
    const question = tool('PreToolUse', 'AskUserQuestion', questions, asked)
    tool('PermissionRequest', 'AskUserQuestion', questions)
    const sibling = tool(
      'PostToolUse',
      'Bash',
      { command: 'sleep 5' },
      { tool_use_id: 'tool-sibling' }
    )

    expect(sibling).toMatchObject({
      state: 'waiting',
      toolName: 'AskUserQuestion',
      interactivePrompt: question?.interactivePrompt
    })
  })

  it('clears AskUserQuestion when its own PostToolUse arrives', () => {
    const asked = { tool_use_id: 'tool-question' }
    tool('PreToolUse', 'AskUserQuestion', pick('a', 'b'), asked)
    const answered = tool('PostToolUse', 'AskUserQuestion', undefined, asked)

    expect(answered?.state).toBe('working')
    expect(answered?.interactivePrompt).toBeUndefined()
  })

  it('does not re-assert the AskUserQuestion prompt on PostToolUse', () => {
    // The question was answered, so PostToolUse must clear the live card instead
    // of re-deriving the `{questions}` prompt from the carried tool input.
    const event = tool('PostToolUse', 'AskUserQuestion', pick('a'))
    expect(event?.toolName).toBe('AskUserQuestion')
    expect(event?.interactivePrompt).toBeUndefined()
  })

  it('captures interactivePrompt for the OpenCode AskUserQuestion route', () => {
    const properties = { questions: [{ question: 'Choose', options: ['x', 'y'] }] }
    const event = hookPane('opencode').post({
      hook_event_name: 'AskUserQuestion',
      ...properties
    })
    expect(event?.payload.state).toBe('waiting')
    expect(event?.payload.interactivePrompt).toBe(JSON.stringify(properties))
  })
})
