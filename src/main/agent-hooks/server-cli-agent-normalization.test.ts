import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentHookServer, _internals } from './server'
import { PANE } from './server.test-fixtures'
import {
  disposeHookRig,
  hookPoster,
  jsonl,
  normalize,
  startHookServer,
  tempDir
} from './server-hook-rig.test-fixture'

type Payload = Record<string, unknown>

const amp = (payload: Payload) => normalize('amp', payload)
const cursor = (payload: Payload) => normalize('cursor', payload)
const copilot = (payload: Payload) => normalize('copilot', payload)

beforeEach(() => _internals.resetCachesForTests())

afterEach(disposeHookRig)

const ampStart = (message: string, threadId?: string) => ({
  hook_event_name: 'agent.start',
  message,
  ...(threadId ? { threadId } : {})
})

describe('Amp hook normalization', () => {
  it('maps agent lifecycle events to working and done states', () => {
    const start = amp(ampStart('wire Amp hooks'))

    expect(start?.payload).toMatchObject({
      state: 'working',
      prompt: 'wire Amp hooks',
      agentType: 'amp'
    })

    const done = amp({
      hook_event_name: 'agent.end',
      message: 'wire Amp hooks',
      status: 'done'
    })

    expect(done?.payload).toMatchObject({
      state: 'done',
      prompt: 'wire Amp hooks',
      agentType: 'amp'
    })
  })

  it('surfaces Amp tool call and result context while preserving the prompt', () => {
    amp(ampStart('run tests'))

    const toolCall = amp({
      hook_event_name: 'tool.call',
      tool: 'shell_command',
      input: { command: 'pnpm test --run src/main/amp/hook-service.test.ts' }
    })

    expect(toolCall?.payload).toMatchObject({
      state: 'working',
      prompt: 'run tests',
      agentType: 'amp',
      toolName: 'shell_command',
      toolInput: 'pnpm test --run src/main/amp/hook-service.test.ts'
    })

    const result = amp({
      hook_event_name: 'tool.result',
      tool: 'shell_command',
      input: { command: 'pnpm test --run src/main/amp/hook-service.test.ts' },
      status: 'done',
      output: 'tests passed'
    })

    expect(result?.payload).toMatchObject({
      state: 'working',
      prompt: 'run tests',
      agentType: 'amp',
      toolName: 'shell_command',
      toolInput: 'pnpm test --run src/main/amp/hook-service.test.ts',
      lastAssistantMessage: 'tests passed'
    })
  })

  it('does not let Amp tool result messages overwrite the cached prompt', () => {
    amp(ampStart('run tests'))

    const result = amp({
      hook_event_name: 'tool.result',
      tool: 'shell_command',
      input: { command: 'pnpm test' },
      message: 'tests passed'
    })

    expect(result?.payload).toMatchObject({
      state: 'working',
      prompt: 'run tests',
      agentType: 'amp',
      lastAssistantMessage: 'tests passed'
    })

    const done = amp({
      hook_event_name: 'agent.end',
      status: 'done'
    })

    expect(done?.payload).toMatchObject({
      state: 'done',
      prompt: 'run tests',
      agentType: 'amp'
    })
  })

  it('keeps Amp prompt and tool caches isolated by thread id within one pane', () => {
    amp(ampStart('first task', 'thread-a'))

    amp(ampStart('second task', 'thread-b'))

    const threadAResult = amp({
      hook_event_name: 'tool.result',
      threadId: 'thread-a',
      tool: 'shell_command',
      input: { command: 'pnpm test:a' },
      output: 'first done'
    })

    expect(threadAResult?.payload).toMatchObject({
      state: 'working',
      prompt: 'first task',
      agentType: 'amp',
      toolName: 'shell_command',
      toolInput: 'pnpm test:a',
      lastAssistantMessage: 'first done'
    })

    const threadBDone = amp({
      hook_event_name: 'agent.end',
      threadId: 'thread-b',
      status: 'done'
    })

    expect(threadBDone?.payload).toMatchObject({
      state: 'done',
      prompt: 'second task',
      agentType: 'amp'
    })
  })

  it('drops stale Amp tool events that arrive after the thread ended', () => {
    amp(ampStart('run tests', 'thread-a'))

    const done = amp({
      hook_event_name: 'agent.end',
      threadId: 'thread-a',
      status: 'done'
    })

    expect(done?.payload).toMatchObject({
      state: 'done',
      prompt: 'run tests',
      agentType: 'amp'
    })

    const staleToolResult = amp({
      hook_event_name: 'tool.result',
      threadId: 'thread-a',
      tool: 'shell_command',
      input: { command: 'pnpm test' },
      message: 'tests passed'
    })

    expect(staleToolResult).toBeNull()
  })

  it('does not mark Amp tool result messages as explicit prompts', () => {
    amp(ampStart('run tests', 'thread-a'))

    const result = amp({
      hook_event_name: 'tool.result',
      threadId: 'thread-a',
      tool: 'shell_command',
      input: { command: 'pnpm test' },
      message: 'tests passed'
    })

    expect(result?.payload).toMatchObject({
      state: 'working',
      prompt: 'run tests',
      agentType: 'amp',
      lastAssistantMessage: 'tests passed'
    })
    expect(result?.hasExplicitPrompt).toBeUndefined()
  })

  it('marks cancelled Amp turns as interrupted done states', () => {
    const cancelled = amp({
      hook_event_name: 'agent.end',
      message: 'stop this run',
      status: 'cancelled'
    })

    expect(cancelled?.payload).toMatchObject({
      state: 'done',
      prompt: 'stop this run',
      agentType: 'amp',
      interrupted: true
    })
  })

  it('treats session.start as cache reset without creating a visible row', () => {
    amp(ampStart('old prompt'))

    const sessionStart = amp({ hook_event_name: 'session.start', threadId: 'thread-1' })
    expect(sessionStart).toBeNull()

    const nextTool = amp({
      hook_event_name: 'tool.call',
      tool: 'Read',
      input: { file_path: '/tmp/file.ts' }
    })

    expect(nextTool?.payload).toMatchObject({
      state: 'working',
      prompt: '',
      agentType: 'amp',
      toolName: 'Read',
      toolInput: '/tmp/file.ts'
    })
  })
})

function relay(event: NonNullable<ReturnType<typeof cursor>>): void {
  const { paneKey, tabId, worktreeId, payload } = event
  agentHookServer.ingestRemote({ paneKey, tabId, worktreeId, payload }, 'conn-1')
}

describe('Cursor hook normalization', () => {
  it('publishes the conversation identity through the owning hook store', () => {
    const result = cursor({
      hook_event_name: 'beforeSubmitPrompt',
      prompt: 'remember the codeword',
      conversation_id: 'conversation-742'
    })
    expect(result?.providerSession).toEqual({ key: 'conversation_id', id: 'conversation-742' })
  })

  it('beforeSubmitPrompt maps to working and captures the prompt', () => {
    const result = cursor({ hook_event_name: 'beforeSubmitPrompt', prompt: 'add a README' })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.agentType).toBe('cursor')
    expect(result?.payload.prompt).toBe('add a README')
  })

  it('stop maps to done', () => {
    const result = cursor({ hook_event_name: 'stop', status: 'completed' })
    expect(result?.payload.state).toBe('done')
    expect(result?.payload.agentType).toBe('cursor')
    expect(result?.payload.interrupted).toBeUndefined()
  })

  it('stop with non-completed status marks the turn interrupted', () => {
    const result = cursor({ hook_event_name: 'stop', status: 'cancelled' })
    expect(result?.payload.state).toBe('done')
    expect(result?.payload.interrupted).toBe(true)
  })

  it('beforeShellExecution maps to working with the pending command as toolInput', () => {
    const result = cursor({ hook_event_name: 'beforeShellExecution', command: 'rm -rf /tmp/foo' })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.toolName).toBe('Shell')
    expect(result?.payload.toolInput).toBe('rm -rf /tmp/foo')
  })

  it('beforeMCPExecution maps to working', () => {
    const result = cursor({
      hook_event_name: 'beforeMCPExecution',
      tool_name: 'fetch',
      url: 'https://x'
    })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.toolName).toBe('fetch')
  })

  it('preToolUse surfaces tool name + input preview and stays working', () => {
    const result = cursor({
      hook_event_name: 'preToolUse',
      tool_name: 'Read',
      tool_input: { file_path: '/repo/src/app.ts' }
    })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.toolName).toBe('Read')
    expect(result?.payload.toolInput).toBe('/repo/src/app.ts')
  })

  it('postToolUseFailure surfaces the error and clears stale tool fields', () => {
    cursor({
      hook_event_name: 'preToolUse',
      tool_name: 'Read',
      tool_input: { file_path: '/repo/src/app.ts' }
    })
    const failed = cursor({
      hook_event_name: 'postToolUseFailure',
      tool_name: 'Read',
      tool_input: { file_path: '/repo/src/app.ts' },
      error_message: 'file not found'
    })
    // Why: keeping toolName would let the compact sidebar show the tool instead of the failure text, hiding the error.
    expect(failed?.payload).toMatchObject({
      state: 'working',
      lastAssistantMessage: 'file not found'
    })
    expect(failed?.payload.toolName).toBeUndefined()
    expect(failed?.payload.toolInput).toBeUndefined()
  })

  it('afterAgentResponse carries text into lastAssistantMessage', () => {
    const result = cursor({
      hook_event_name: 'afterAgentResponse',
      text: 'Done — wrote the README.'
    })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.lastAssistantMessage).toBe('Done — wrote the README.')
  })

  it('late afterAgentResponse after stop keeps Cursor done instead of resurrecting working', () => {
    const submit = cursor({ hook_event_name: 'beforeSubmitPrompt', prompt: 'add tests' })
    expect(submit).not.toBeNull()
    if (!submit) {
      throw new Error('expected Cursor beforeSubmitPrompt to normalize')
    }
    relay(submit)

    const stop = cursor({ hook_event_name: 'stop', status: 'completed' })
    expect(stop).not.toBeNull()
    if (!stop) {
      throw new Error('expected Cursor stop to normalize')
    }
    relay(stop)

    const response = cursor({ hook_event_name: 'afterAgentResponse', text: 'All set.' })
    expect(response?.payload.state).toBe('done')
    expect(response?.payload.lastAssistantMessage).toBe('All set.')
    if (!response) {
      throw new Error('expected Cursor afterAgentResponse to normalize')
    }

    relay(response)
    expect(agentHookServer.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        state: 'done',
        agentType: 'cursor',
        prompt: 'add tests',
        lastAssistantMessage: 'All set.'
      })
    ])
  })

  it('beforeSubmitPrompt clears the cached tool state from a prior turn', () => {
    cursor({
      hook_event_name: 'preToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: '/stale.ts' }
    })
    const result = cursor({ hook_event_name: 'beforeSubmitPrompt', prompt: 'new turn' })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.prompt).toBe('new turn')
    expect(result?.payload.toolName).toBeUndefined()
    expect(result?.payload.toolInput).toBeUndefined()
  })

  it('subsequent stop preserves the cached prompt from beforeSubmitPrompt', () => {
    cursor({ hook_event_name: 'beforeSubmitPrompt', prompt: 'add tests' })
    const stop = cursor({ hook_event_name: 'stop', status: 'completed' })
    expect(stop?.payload.state).toBe('done')
    expect(stop?.payload.prompt).toBe('add tests')
  })

  it('unknown event name returns null', () => {
    const result = cursor({ hook_event_name: 'somethingElse' })
    expect(result).toBeNull()
  })
})

describe('Copilot hook normalization', () => {
  it('UserPromptSubmit maps to working and captures the prompt', () => {
    const result = copilot({ hook_event_name: 'UserPromptSubmit', prompt: 'add a migration' })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.agentType).toBe('copilot')
    expect(result?.payload.prompt).toBe('add a migration')
  })

  it('accepts camelCase Copilot event names from older hook configs', () => {
    const result = copilot({ hook_event_name: 'userPromptSubmitted', prompt: 'camel event' })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.prompt).toBe('camel event')
  })

  it('captures the Copilot provider session from SessionStart and Stop', () => {
    const sessionId = '940237d9-c712-48e8-bca1-fd75fc4a8d4b'
    const started = copilot({ hook_event_name: 'SessionStart', session_id: sessionId })
    expect(started?.providerSession).toEqual({ key: 'session_id', id: sessionId })

    const stopped = copilot({ hook_event_name: 'Stop', session_id: sessionId })
    expect(stopped?.payload.state).toBe('done')
    expect(stopped?.providerSession).toEqual({ key: 'session_id', id: sessionId })
  })

  it('captures the Copilot provider session from a camelCase sessionId', () => {
    const result = copilot({ hookEventName: 'agentStop', sessionId: 'copilot-camel' })
    expect(result?.providerSession).toEqual({ key: 'session_id', id: 'copilot-camel' })
  })

  it("does not take a Copilot helper's own session as the pane's resume identity", () => {
    const result = copilot({
      hook_event_name: 'PreToolUse',
      session_id: 'helper-session',
      agent_id: 'helper-agent',
      tool_name: 'bash'
    })
    expect(result?.providerSession).toBeUndefined()
  })

  it('infers Copilot user prompt payloads that omit hook_event_name', () => {
    const result = copilot({ prompt: 'raw prompt payload' })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.prompt).toBe('raw prompt payload')
  })

  it('captures initialPrompt from Copilot sessionStart payloads', () => {
    const result = copilot({ initialPrompt: 'first prompt' })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.prompt).toBe('first prompt')
  })

  it('PreToolUse stays working and surfaces tool context', () => {
    const result = copilot({
      hook_event_name: 'PreToolUse',
      toolName: 'bash',
      toolInput: { command: 'pnpm test' }
    })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.toolName).toBe('bash')
    expect(result?.payload.toolInput).toBe('pnpm test')
  })

  it('PostToolUseFailure surfaces the error and clears stale tool fields', () => {
    copilot({
      hook_event_name: 'PreToolUse',
      toolName: 'bash',
      toolInput: { command: 'pnpm test' }
    })
    const failed = copilot({
      hook_event_name: 'PostToolUseFailure',
      toolName: 'bash',
      toolInput: { command: 'pnpm test' },
      error_message: 'command not found'
    })
    // Why: keeping toolName would let the compact sidebar show the tool instead of the failure text, hiding the error.
    expect(failed?.payload).toMatchObject({
      state: 'working',
      lastAssistantMessage: 'command not found'
    })
    expect(failed?.payload.toolName).toBeUndefined()
    expect(failed?.payload.toolInput).toBeUndefined()
  })

  it('PreToolUse ask_user maps to blocked and surfaces the question', () => {
    copilot({ prompt: 'ask me a question' })
    const result = copilot({
      toolCalls: [
        {
          name: 'ask_user',
          args: JSON.stringify({ question: 'Which deployment target should I use?' })
        }
      ]
    })
    expect(result?.payload.state).toBe('blocked')
    expect(result?.payload.prompt).toBe('ask me a question')
    expect(result?.payload.toolName).toBe('ask_user')
    expect(result?.payload.toolInput).toBe('Which deployment target should I use?')
    expect(result?.payload.lastAssistantMessage).toBe('Which deployment target should I use?')
  })

  it('PermissionRequest stays working and preserves tool context', () => {
    const result = copilot({
      hook_event_name: 'PermissionRequest',
      tool_name: 'bash',
      tool_input: { command: 'rm -rf /tmp/quirky-test' }
    })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.toolName).toBe('bash')
    expect(result?.payload.toolInput).toBe('rm -rf /tmp/quirky-test')
  })

  it('surfaces lowercase Copilot file tool input previews', () => {
    const result = copilot({
      hook_event_name: 'PreToolUse',
      tool_name: 'edit',
      tool_input: { path: '/repo/src/app.ts' }
    })
    expect(result?.payload.toolName).toBe('edit')
    expect(result?.payload.toolInput).toBe('/repo/src/app.ts')
  })

  it('Notification(permission_prompt) maps to blocked and surfaces message text', () => {
    const result = copilot({
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
      title: 'Approval needed',
      message: 'Allow Bash to run?'
    })
    expect(result?.payload.state).toBe('blocked')
    expect(result?.payload.lastAssistantMessage).toBe('Allow Bash to run?')
  })

  it('Notification(elicitation_dialog) preserves the cached prompt', () => {
    copilot({ hook_event_name: 'UserPromptSubmit', prompt: 'deploy the app' })
    const result = copilot({
      hook_event_name: 'Notification',
      notification_type: 'elicitation_dialog',
      message: 'Which environment?'
    })
    expect(result?.payload.state).toBe('blocked')
    expect(result?.payload.prompt).toBe('deploy the app')
    expect(result?.payload.lastAssistantMessage).toBe('Which environment?')
    expect(result?.hasExplicitPrompt).toBe(false)
  })

  it('later progress clears a prior blocked state for the same pane', () => {
    copilot({
      hook_event_name: 'PermissionRequest',
      tool_name: 'bash',
      tool_input: { command: 'pnpm build' }
    })
    const result = copilot({
      hook_event_name: 'PostToolUse',
      tool_name: 'bash',
      tool_input: { command: 'pnpm build' },
      tool_result: { text_result_for_llm: 'build passed' }
    })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.lastAssistantMessage).toBe('build passed')
  })

  it('Stop reads the final assistant message from Copilot transcript events', () => {
    const transcriptPath = join(tempDir(), 'events.jsonl')
    const lines = [
      {
        type: 'assistant.message',
        data: {
          content: '',
          toolRequests: [{ name: 'bash', arguments: { command: 'pnpm test' } }]
        }
      },
      {
        type: 'assistant.message',
        data: { content: 'Done - tests pass now.', toolRequests: [] }
      }
    ]
    writeFileSync(transcriptPath, jsonl(...lines))

    const result = copilot({ hook_event_name: 'Stop', transcript_path: transcriptPath })

    expect(result?.payload.state).toBe('done')
    expect(result?.payload.lastAssistantMessage).toBe('Done - tests pass now.')
  })

  it('unknown event name returns null', () => {
    const result = copilot({ hook_event_name: 'somethingElse' })
    expect(result).toBeNull()
  })

  it('accepts authenticated HTTP posts on /hook/copilot', async () => {
    const server = await startHookServer()
    const listener = vi.fn()
    server.setListener(listener)

    await hookPoster(
      server,
      'copilot'
    )({
      hook_event_name: 'Notification',
      notificationType: 'permission_prompt'
    })

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: PANE,
        payload: expect.objectContaining({ state: 'blocked', agentType: 'copilot' })
      })
    )
  })

  it('updates Copilot Stop with final transcript text after a non-blocking retry', async () => {
    const server = await startHookServer()
    const transcriptPath = join(tempDir(), 'events.jsonl')
    writeFileSync(transcriptPath, '')
    const post = hookPoster(server, 'copilot')
    const listener = vi.fn()
    server.setListener(listener)
    const done = (lastAssistantMessage: string | undefined) =>
      expect.objectContaining({
        payload: expect.objectContaining({ state: 'done', lastAssistantMessage })
      })

    await post({
      hook_event_name: 'PostToolUse',
      tool_result: { text_result_for_llm: 'stale tool output' }
    })
    await post({ hook_event_name: 'Stop', transcript_path: transcriptPath })
    await post({ hook_event_name: 'SessionEnd', reason: 'complete' })
    expect(listener).toHaveBeenLastCalledWith(done(undefined))

    // Let the first 50ms retry miss so continuation across SessionEnd is proven.
    await new Promise((resolve) => setTimeout(resolve, 70))
    writeFileSync(
      transcriptPath,
      jsonl({ type: 'assistant.message', data: { content: 'Done after transcript flush.' } })
    )
    await new Promise((resolve) => setTimeout(resolve, 120))

    expect(listener).toHaveBeenLastCalledWith(done('Done after transcript flush.'))
  })
})
