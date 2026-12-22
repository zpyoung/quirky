import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _internals } from './server'
import { disposeHookRig, jsonl, normalize, tempDir } from './server-hook-rig.test-fixture'

beforeEach(() => _internals.resetCachesForTests())

afterEach(disposeHookRig)

const claude = (payload: Record<string, unknown>) => normalize('claude', payload)

const tool = (hook_event_name: string, tool_name?: string, tool_input?: unknown, extra = {}) => ({
  hook_event_name,
  tool_name,
  tool_input,
  ...extra
})

const text = (value: string) => ({ content: [{ type: 'text', text: value }] })

describe('Claude hook normalization', () => {
  it.each([
    {
      name: 'PostToolUse for Edit surfaces toolName + file_path preview',
      hook: tool(
        'PostToolUse',
        'Edit',
        { file_path: '/src/config.ts', old_string: 'a', new_string: 'b' },
        { tool_response: {} }
      ),
      state: 'working',
      toolName: 'Edit',
      toolInput: '/src/config.ts'
    },
    {
      name: 'PostToolUse for Grep surfaces the search pattern',
      hook: tool('PostToolUse', 'Grep', { pattern: 'foo.*bar', path: '/src' }),
      state: 'working',
      toolName: 'Grep',
      toolInput: 'foo.*bar'
    },
    {
      // Why: a per-tool allowlist picks the preview field; unrecognized tools render name-only to avoid guessing a misleading field (e.g. an opaque ID).
      name: 'PostToolUse for an unknown tool surfaces the name without input',
      hook: tool('PostToolUse', 'BespokeTool', { irrelevantFlag: true, summary: 'doing it' }),
      state: 'working',
      toolName: 'BespokeTool',
      toolInput: undefined
    },
    {
      name: 'PreToolUse normalizes to working + tool fields',
      hook: tool('PreToolUse', 'Read', { file_path: '/src/index.ts' }),
      state: 'working',
      toolName: 'Read',
      toolInput: '/src/index.ts'
    },
    {
      name: 'PermissionRequest normalizes to waiting + tool fields',
      hook: tool('PermissionRequest', 'Bash', { command: 'rm -rf build' }),
      state: 'waiting',
      toolName: 'Bash',
      toolInput: 'rm -rf build'
    }
  ])('$name', ({ hook, state, toolName, toolInput }) => {
    const result = claude(hook)
    expect(result?.payload.state).toBe(state)
    expect(result?.payload.toolName).toBe(toolName)
    expect(result?.payload.toolInput).toBe(toolInput)
  })

  it('PostToolUse for Bash surfaces the command string', () => {
    const result = claude(
      tool(
        'PostToolUse',
        'Bash',
        { command: 'pnpm test --run' },
        { tool_response: text('tests passed') }
      )
    )
    expect(result?.payload.toolName).toBe('Bash')
    expect(result?.payload.toolInput).toBe('pnpm test --run')
    expect(result?.payload.lastAssistantMessage).toBe('tests passed')
  })

  it('flags a PostToolUse preview as tool output so native chat will not show it as the reply', () => {
    // Regression: a Bash result rendered verbatim as an immortal "assistant" bubble in
    // mobile native chat. The status card still gets the preview; only its provenance is new.
    const result = claude(
      tool(
        'PostToolUse',
        'Bash',
        { command: 'cat lifecycle.ts' },
        { tool_response: text('Exit code 1\nimport { Foo }') }
      )
    )
    expect(result?.payload.lastAssistantMessage).toBe('Exit code 1\nimport { Foo }')
    expect(result?.payload.lastAssistantMessageIsToolOutput).toBe(true)
  })

  it('flags a PostToolUseFailure preview as tool output', () => {
    const result = claude(
      tool('PostToolUseFailure', 'Write', undefined, { error: 'file is read-only' })
    )
    expect(result?.payload.lastAssistantMessage).toBe('file is read-only')
    expect(result?.payload.lastAssistantMessageIsToolOutput).toBe(true)
  })

  it('leaves real assistant prose at Stop unflagged', () => {
    claude(tool('PostToolUse', 'Bash', { command: 'ls' }, { tool_response: text('a.ts b.ts') }))
    // The prose turn must not inherit the previous tool result's flag.
    const stopped = claude({
      hook_event_name: 'Stop',
      last_assistant_message: 'Here are the files.'
    })
    expect(stopped?.payload.lastAssistantMessage).toBe('Here are the files.')
    expect(stopped?.payload.lastAssistantMessageIsToolOutput).toBeUndefined()
  })

  it('PostToolUseFailure clears stale tool fields until the next PreToolUse', () => {
    const config = { file_path: '/src/config.ts' }
    claude(tool('PreToolUse', 'Edit', config))
    const failed = claude(
      tool('PostToolUseFailure', 'Edit', config, { error: 'file is read-only' })
    )
    expect(failed?.payload).toMatchObject({
      state: 'working',
      lastAssistantMessage: 'file is read-only'
    })
    expect(failed?.payload.toolName).toBeUndefined()
    expect(failed?.payload.toolInput).toBeUndefined()

    const retry = claude(tool('PreToolUse', 'Read', config))
    expect(retry?.payload).toMatchObject({
      state: 'working',
      toolName: 'Read',
      toolInput: '/src/config.ts'
    })
  })

  it.each([
    {
      name: 'PermissionRequest for a fresh tool without input preview clears cached tool input',
      before: tool('PreToolUse', 'Bash', { command: 'pnpm test' }),
      toolName: 'BespokeTool'
    },
    {
      name: 'PermissionRequest for the same tool without input preview clears cached tool input',
      before: tool('PreToolUse', 'BespokeTool', 'old preview'),
      toolName: 'BespokeTool'
    },
    {
      name: 'PermissionRequest without a tool name does not inherit stale tool details when input is explicit',
      before: tool('PreToolUse', 'Bash', { command: 'pnpm test' }),
      toolName: undefined
    }
  ])('$name', ({ before, toolName }) => {
    claude(before)
    const result = claude(tool('PermissionRequest', toolName, { request_id: 'approval-1' }))
    expect(result?.payload.state).toBe('waiting')
    expect(result?.payload.toolName).toBe(toolName)
    expect(result?.payload.toolInput).toBeUndefined()
  })

  it('UserPromptSubmit clears the cached tool state from the prior turn', () => {
    claude(tool('PostToolUse', 'Edit', { file_path: '/src/stale.ts' }))
    const result = claude({ hook_event_name: 'UserPromptSubmit', prompt: 'Do the next thing' })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.prompt).toBe('Do the next thing')
    expect(result?.payload.toolName).toBeUndefined()
    expect(result?.payload.toolInput).toBeUndefined()
  })

  it('Stop carries last_assistant_message directly when present', () => {
    const result = claude({
      hook_event_name: 'Stop',
      last_assistant_message: 'what is up my dude'
    })
    expect(result?.payload.state).toBe('done')
    expect(result?.payload.lastAssistantMessage).toBe('what is up my dude')
  })

  it('StopFailure maps to done without copying provider error text', () => {
    claude({ hook_event_name: 'UserPromptSubmit', prompt: 'say hi' })
    const result = claude({
      hook_event_name: 'StopFailure',
      error: 'invalid_request',
      error_details: 'model is not supported',
      last_assistant_message: 'API Error: model is not supported'
    })
    expect(result?.payload.state).toBe('done')
    expect(result?.payload.prompt).toBe('say hi')
    expect(result?.payload.lastAssistantMessage).toBeUndefined()
  })

  const assistant = (content: unknown) => ({
    role: 'assistant',
    message: { role: 'assistant', content }
  })
  const listCall = assistant([
    { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }
  ])
  // Why: large tool_result entries push the final reply past the first 64 KB chunk; the scan must keep reading backward to find it.
  const bulkyResult = {
    role: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(70_000) }]
    }
  }

  describe('Stop transcript scan', () => {
    it.each([
      {
        name: 'surfaces the most recent assistant text entry',
        lines: [
          { role: 'user', content: 'hi' },
          assistant('earlier reply'),
          { role: 'user', content: 'do it' },
          assistant([{ type: 'text', text: 'final reply' }])
        ],
        expected: 'final reply'
      },
      {
        name: 'skips tool_use-only assistant entries to find the previous text reply',
        lines: [assistant('the answer is 42'), listCall],
        expected: 'the answer is 42'
      },
      {
        name: 'finds an assistant reply that sits past the first chunk boundary',
        lines: [assistant('deeply buried reply'), bulkyResult, listCall],
        expected: 'deeply buried reply'
      },
      {
        name: 'returns undefined when the transcript has no assistant text at all',
        lines: [{ role: 'user', content: 'hi' }, listCall],
        expected: undefined
      }
    ])('$name', ({ lines, expected }) => {
      const transcript_path = join(tempDir(), 'transcript.jsonl')
      writeFileSync(transcript_path, jsonl(...lines))
      const result = claude({ hook_event_name: 'Stop', transcript_path })
      expect(result?.payload.lastAssistantMessage).toBe(expected)
    })
  })

  it('merges tool fields across consecutive events in the same turn', () => {
    claude(tool('PreToolUse', 'Bash', { command: 'ls -la' }))
    // Stop event has no tool fields, so the merged snapshot must keep the earlier PreToolUse values.
    const stop = claude({ hook_event_name: 'Stop' })
    expect(stop?.payload.state).toBe('done')
    expect(stop?.payload.toolName).toBe('Bash')
    expect(stop?.payload.toolInput).toBe('ls -la')
  })
})
