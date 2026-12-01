import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import { installBrainstormReadOnlyGateSource } from '../native-chat/brainstorm/brainstorm-read-only-gate'
import { buildClaudePermissionCallbacks } from './claude-structured-inbound-control'
import { ClaudePromptRegistry } from './claude-structured-prompt-replies'

const SCRATCH = '/state/chat-scratch/0123456789abcdef0123456789abcdef'
const FOLDER = '/repo/.quirky/brainstorms/csv-export'
const DENIED = 'Brainstorm is read-only until hand-off'

let readOnly: boolean

beforeEach(() => {
  readOnly = true
  installBrainstormReadOnlyGateSource(async (sessionId) =>
    sessionId === 'session-1' && readOnly ? { scratchDir: SCRATCH, sessionFolder: FOLDER } : null
  )
})

afterEach(() => installBrainstormReadOnlyGateSource(null))

function callbacksFor(sessionId = 'session-1') {
  const prompts = new ClaudePromptRegistry()
  const emit = vi.fn()
  const { canUseTool } = buildClaudePermissionCallbacks({ sessionId, prompts, emit })
  return { prompts, emit, canUseTool }
}

function ask(canUseTool: CanUseTool, toolName: string, input: Record<string, unknown>) {
  return canUseTool(toolName, input, {
    requestId: 'perm-1',
    toolUseID: 'tool-1',
    signal: new AbortController().signal
  })
}

describe('the read-only brainstorm gate on Claude permission requests', () => {
  it.each([
    ['Edit', { file_path: '/repo/src/app.ts' }],
    ['MultiEdit', { file_path: '/repo/src/app.ts' }],
    ['Write', { file_path: '/repo/src/new.ts', content: 'x' }],
    ['NotebookEdit', { notebook_path: '/repo/analysis.ipynb' }],
    ['Write', { file_path: `${FOLDER}/logic.md`, content: 'x' }],
    ['Write', { file_path: `${SCRATCH}/../escape.json`, content: 'x' }]
  ])('denies %s outside the scratch folder without asking the owner', async (tool, input) => {
    const control = callbacksFor()

    await expect(ask(control.canUseTool, tool, input)).resolves.toEqual({
      behavior: 'deny',
      message: DENIED,
      toolUseID: 'tool-1'
    })
    expect(control.emit).not.toHaveBeenCalled()
    expect(control.prompts.find('perm-1')).toBeNull()
  })

  it('allows an edit inside the scratch folder, which is where the agent writes its step files', async () => {
    const control = callbacksFor()
    const input = { file_path: `${SCRATCH}/step.json`, content: '{}' }

    await expect(ask(control.canUseTool, 'Write', input)).resolves.toEqual({
      behavior: 'allow',
      updatedInput: input,
      toolUseID: 'tool-1'
    })
    expect(control.emit).not.toHaveBeenCalled()
  })

  it.each([
    'quirky brainstorm step --file /state/chat-scratch/x/step.json',
    'quirky view open',
    'git status',
    'cat src/app.ts | head -20'
  ])('lets the read-only command %s run without a prompt', async (command) => {
    const control = callbacksFor()

    await expect(ask(control.canUseTool, 'Bash', { command })).resolves.toMatchObject({
      behavior: 'allow'
    })
    expect(control.emit).not.toHaveBeenCalled()
  })

  it.each([
    ['Bash', { command: 'rm -rf node_modules' }],
    ['Bash', { command: 'echo hi > src/app.ts' }],
    ['Bash', { command: 'sed -i s/a/b/ src/app.ts' }],
    ['Bash', { command: 'cat a && rm b' }],
    ['Read', { file_path: '/repo/src/app.ts' }],
    ['WebFetch', { url: 'https://example.com' }]
  ])('leaves %s to the owner when the policy cannot prove it harmless', async (tool, input) => {
    const control = callbacksFor()
    const answered = ask(control.canUseTool, tool, input)

    await vi.waitFor(() => expect(control.emit).toHaveBeenCalledTimes(1))
    control.prompts.find('perm-1')?.prompt.settle({
      behavior: 'deny',
      message: 'no',
      toolUseID: 'tool-1'
    })
    await expect(answered).resolves.toMatchObject({ behavior: 'deny', message: 'no' })
  })

  it('applies to the brainstorm chat only, and stops once hand-off lifts read-only', async () => {
    const other = callbacksFor('session-2')
    const answeredOther = ask(other.canUseTool, 'Edit', { file_path: '/repo/src/app.ts' })
    await vi.waitFor(() => expect(other.emit).toHaveBeenCalledTimes(1))
    other.prompts.find('perm-1')?.prompt.settle({ behavior: 'allow', toolUseID: 'tool-1' })
    await expect(answeredOther).resolves.toMatchObject({ behavior: 'allow' })

    readOnly = false
    const handedOff = callbacksFor()
    const answered = ask(handedOff.canUseTool, 'Edit', { file_path: '/repo/src/app.ts' })
    await vi.waitFor(() => expect(handedOff.emit).toHaveBeenCalledTimes(1))
    handedOff.prompts.find('perm-1')?.prompt.settle({ behavior: 'allow', toolUseID: 'tool-1' })
    await expect(answered).resolves.toMatchObject({ behavior: 'allow' })
  })

  it('asks as it always did when no host installed a gate', async () => {
    installBrainstormReadOnlyGateSource(null)
    const control = callbacksFor()
    const answered = ask(control.canUseTool, 'Edit', { file_path: '/repo/src/app.ts' })

    expect(control.emit).toHaveBeenCalledTimes(1)
    control.prompts.find('perm-1')?.prompt.settle({ behavior: 'allow', toolUseID: 'tool-1' })
    await expect(answered).resolves.toMatchObject({ behavior: 'allow' })
  })

  it('registers the prompt in the same tick when the host knows the chat has no brainstorm', async () => {
    installBrainstormReadOnlyGateSource(() => null)
    const control = callbacksFor()
    const answered = ask(control.canUseTool, 'Bash', { command: 'ls' })

    expect(control.emit).toHaveBeenCalledTimes(1)
    control.prompts.find('perm-1')?.prompt.settle({ behavior: 'allow', toolUseID: 'tool-1' })
    await expect(answered).resolves.toMatchObject({ behavior: 'allow' })
  })
})
