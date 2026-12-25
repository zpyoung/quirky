import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import { ClaudePromptRegistry } from './claude-structured-prompt-replies'
import { buildClaudePermissionCallbacks } from './claude-structured-inbound-control'
import {
  CONSULT_PEER_QUESTION_REPLY,
  CONSULT_PEER_READ_ONLY_REASON,
  installReadOnlySessionSource,
  READ_ONLY_CHAT_REASON
} from '../native-chat/read-only-session-gate'
import { installHostWithLimitedChat } from '../native-chat/limited-chat-session-test-support'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { AgentSessionPeerOf } from '../../shared/consult/consult-peer-record'

type CanUseToolOptions = Parameters<CanUseTool>[2]

function permissionOptions(
  requestId: string,
  toolUseID: string,
  signal: AbortSignal,
  suggestions?: CanUseToolOptions['suggestions'],
  presentation: Partial<CanUseToolOptions> = {}
): CanUseToolOptions {
  // Spread first so the required fields below stay definite rather than optional.
  return {
    ...presentation,
    requestId,
    toolUseID,
    signal,
    ...(suggestions ? { suggestions } : {})
  }
}

function callbacksFor(readOnlyCallRefusal?: (tool: string) => string | null) {
  const prompts = new ClaudePromptRegistry()
  const emit = vi.fn()
  const { canUseTool, onUserDialog } = buildClaudePermissionCallbacks({
    sessionId: 'session-1',
    prompts,
    emit,
    ...(readOnlyCallRefusal ? { readOnlyCallRefusal } : {})
  })
  return { prompts, emit, canUseTool, onUserDialog }
}

describe('Claude permission callbacks', () => {
  it('registers a decodable can_use_tool as a durable prompt and settles it from the registry', async () => {
    const control = callbacksFor()
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    const answered = control.canUseTool(
      'Bash',
      { command: 'git status' },
      permissionOptions('perm-1', 'tool-1', controller.signal, [
        { type: 'addRules', rules: [], behavior: 'allow', destination: 'session' }
      ])
    )

    expect(control.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'prompt',
        sessionId: 'session-1',
        prompt: expect.objectContaining({ promptKey: 'perm-1', toolName: 'Bash', kind: 'approval' })
      })
    )
    const found = control.prompts.find('perm-1')
    expect(found?.prompt.suggestions).toEqual([
      { type: 'addRules', rules: [], behavior: 'allow', destination: 'session' }
    ])
    // The prompt's settle is the SDK callback's own resolve — answering resolves this promise.
    found?.prompt.settle({ behavior: 'allow', toolUseID: 'tool-1' })
    await expect(answered).resolves.toEqual({ behavior: 'allow', toolUseID: 'tool-1' })
    expect(removeListener).toHaveBeenCalledTimes(1)
  })

  it('keeps the SDK permission presentation and strips terminal escapes', async () => {
    const control = callbacksFor()
    const answered = control.canUseTool(
      'Read',
      { file_path: '/repo/secrets.txt' },
      permissionOptions(
        'perm-presentation',
        'tool-presentation',
        new AbortController().signal,
        [],
        {
          title: '\u001b[31mClaude wants to read secrets.txt\u001b[0m',
          displayName: 'Read file',
          description: 'Read access outside the workspace',
          decisionReason: '\u001b[33mThe path is outside the allowed root.\u001b[0m',
          blockedPath: '/repo/secrets.txt',
          matchedAskRule: { source: 'project', toolName: 'Read', ruleContent: '/repo/**' }
        }
      )
    )

    const prompt = control.prompts.find('perm-presentation')?.prompt
    expect(prompt).toMatchObject({
      title: 'Claude wants to read secrets.txt',
      displayName: 'Read file',
      description: 'Read access outside the workspace',
      decisionReason: 'The path is outside the allowed root.',
      blockedPath: '/repo/secrets.txt',
      matchedAskRule: { source: 'project', toolName: 'Read', ruleContent: '/repo/**' }
    })
    expect(JSON.stringify(prompt)).not.toContain('\\u001b')
    prompt?.settle({ behavior: 'deny', message: 'done', toolUseID: 'tool-presentation' })
    await expect(answered).resolves.toMatchObject({ behavior: 'deny' })
  })

  it('classifies a plan before generic permission registration', async () => {
    const control = callbacksFor()
    const register = vi.spyOn(control.prompts, 'register')
    const answered = control.canUseTool(
      'ExitPlanMode',
      { plan: '# Release\n\n- Run tests', planFilePath: '/repo/plan.md' },
      permissionOptions('perm-plan', 'tool-plan', new AbortController().signal)
    )

    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: { kind: 'plan', text: '# Release\n\n- Run tests', filePath: '/repo/plan.md' }
      })
    )
    const prompt = control.prompts.find('perm-plan')?.prompt
    expect(prompt?.subject?.kind).toBe('plan')
    prompt?.settle({ behavior: 'deny', message: 'done', toolUseID: 'tool-plan' })
    await expect(answered).resolves.toMatchObject({ behavior: 'deny' })
  })

  it('denies a malformed permission request without registering a prompt', async () => {
    const control = callbacksFor()
    const answered = control.canUseTool(
      '',
      {},
      permissionOptions('perm-2', 'tool-2', new AbortController().signal)
    )

    await expect(answered).resolves.toEqual({
      behavior: 'deny',
      message: 'Quirky could not decode this permission request.',
      toolUseID: 'tool-2'
    })
    expect(control.prompts.find('perm-2')).toBeNull()
    expect(control.emit).not.toHaveBeenCalled()
  })

  it('settles a pending prompt with null and forgets it when the abort signal fires', async () => {
    const control = callbacksFor()
    const controller = new AbortController()
    const answered = control.canUseTool(
      'Bash',
      { command: 'ls' },
      permissionOptions('perm-3', 'tool-3', controller.signal)
    )
    expect(control.prompts.find('perm-3')).not.toBeNull()

    controller.abort()

    await expect(answered).resolves.toBeNull()
    expect(control.emit).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'prompt-cancelled', promptKey: 'perm-3' })
    )
    // Forgotten: a late answer can no longer find the prompt to authorize the wrong tool.
    expect(control.prompts.find('perm-3')).toBeNull()
  })

  it('cancels a request whose abort raced ahead of delivery without emitting a prompt', async () => {
    const control = callbacksFor()
    const controller = new AbortController()
    controller.abort()

    const answered = control.canUseTool(
      'Bash',
      { command: 'ls' },
      permissionOptions('perm-4', 'tool-4', controller.signal)
    )

    await expect(answered).resolves.toBeNull()
    expect(control.prompts.find('perm-4')).toBeNull()
    expect(control.emit).toHaveBeenCalledTimes(1)
    expect(control.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'prompt-cancelled', promptKey: 'perm-4' })
    )
  })

  it('settles every in-flight prompt with null when the registry is cleared', async () => {
    const control = callbacksFor()
    const first = control.canUseTool(
      'Bash',
      { command: 'a' },
      permissionOptions('perm-5', 'tool-5', new AbortController().signal)
    )
    const second = control.canUseTool(
      'Bash',
      { command: 'b' },
      permissionOptions('perm-6', 'tool-6', new AbortController().signal)
    )

    // What session close does: settle each pending callback so no promise dangles.
    for (const prompt of control.prompts.clear()) {
      prompt.settle(null)
    }

    await expect(first).resolves.toBeNull()
    await expect(second).resolves.toBeNull()
  })

  it('answers a user dialog deny-safe', async () => {
    const control = callbacksFor()
    await expect(
      control.onUserDialog(
        { dialogKind: 'refusal_fallback_prompt', payload: {} },
        { signal: new AbortController().signal, requestId: 'dialog-1' }
      )
    ).resolves.toEqual({ behavior: 'cancelled' })
  })
})

function peerOf(retiredAt: number | null): AgentSessionPeerOf {
  return {
    leadSessionId: 'lead-1',
    peerKey: 'saved:neon',
    peer: {
      name: 'neon',
      agent: 'claude',
      model: 'opus',
      effort: null,
      color: 'peer-1',
      harnessVersion: null
    },
    lastContextItemId: null,
    retiredAt
  }
}

describe('Claude consult permissions', () => {
  afterEach(() => {
    installReadOnlySessionSource(null)
    setStructuredAgentSessionHost(null)
  })

  it('lets a peer read and search, and refuses everything else without a prompt', async () => {
    installReadOnlySessionSource(() => ({ peerOf: peerOf(null) }))
    const control = callbacksFor()
    const signal = new AbortController().signal
    for (const tool of ['Read', 'Grep', 'Glob']) {
      await expect(
        control.canUseTool(tool, { file_path: '/repo/a.ts' }, permissionOptions(tool, tool, signal))
      ).resolves.toMatchObject({ behavior: 'allow' })
    }
    for (const tool of ['Bash', 'Edit', 'Write', 'WebFetch', 'mcp__github__create_issue']) {
      await expect(
        control.canUseTool(tool, { command: 'ls' }, permissionOptions(tool, tool, signal))
      ).resolves.toMatchObject({ behavior: 'deny', message: CONSULT_PEER_READ_ONLY_REASON })
    }
    await expect(
      control.canUseTool('AskUserQuestion', {}, permissionOptions('ask', 'ask', signal))
    ).resolves.toMatchObject({ behavior: 'deny', message: CONSULT_PEER_QUESTION_REPLY })
    expect(control.emit).not.toHaveBeenCalled()
    expect(control.prompts.find('Bash')).toBeNull()
  })

  it("answers a read-only chat's calls at once, as its launch judges them", async () => {
    installReadOnlySessionSource(() => ({
      launchBounds: { v: 1, isIsolated: true, access: 'read-only' }
    }))
    const ask = (control: ReturnType<typeof callbacksFor>, tool: string) =>
      control.canUseTool(tool, {}, permissionOptions(tool, tool, new AbortController().signal))
    const judged = callbacksFor((tool) => (tool === 'Read' ? null : READ_ONLY_CHAT_REASON))
    const refused = { behavior: 'deny', message: READ_ONLY_CHAT_REASON }

    await expect(ask(judged, 'Read')).resolves.toMatchObject({ behavior: 'allow' })
    await expect(ask(judged, 'AskUserQuestion')).resolves.toMatchObject(refused)
    const unjudged = callbacksFor()
    await expect(ask(unjudged, 'Read')).resolves.toMatchObject(refused)
    expect(judged.emit).not.toHaveBeenCalled()
    expect(unjudged.emit).not.toHaveBeenCalled()
  })

  it('reads the peer record at each call, and a retired peer stays gated', async () => {
    let current: ReturnType<typeof peerOf> | undefined = peerOf(null)
    installReadOnlySessionSource(() => (current ? { peerOf: current } : undefined))
    const control = callbacksFor()
    const signal = new AbortController().signal
    await expect(
      control.canUseTool('Edit', {}, permissionOptions('perm-a', 'tool-a', signal))
    ).resolves.toMatchObject({ behavior: 'deny' })
    current = peerOf(1)
    await expect(
      control.canUseTool('Edit', {}, permissionOptions('perm-b', 'tool-b', signal))
    ).resolves.toMatchObject({ behavior: 'deny' })
    expect(control.emit).not.toHaveBeenCalled()
    current = undefined
    void control.canUseTool('Edit', {}, permissionOptions('perm-c', 'tool-c', signal))
    expect(control.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'prompt' }))
  })

  it("approves a lead's lone quirky consult without a prompt", async () => {
    const control = callbacksFor()
    const signal = new AbortController().signal
    await expect(
      control.canUseTool(
        'Bash',
        { command: 'quirky consult neon "is the cache key stable?"' },
        permissionOptions('perm-consult', 'tool-consult', signal)
      )
    ).resolves.toMatchObject({ behavior: 'allow' })
    expect(control.emit).not.toHaveBeenCalled()
  })

  it('asks a person before a consult from a chat with a limit', () => {
    installHostWithLimitedChat('session-1')
    const control = callbacksFor()
    void control.canUseTool(
      'Bash',
      { command: 'quirky consult neon "x"' },
      permissionOptions('perm-limited', 'tool-limited', new AbortController().signal)
    )
    expect(control.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'prompt' }))
  })

  it('leaves a compound command containing quirky consult to the normal prompt', () => {
    const control = callbacksFor()
    void control.canUseTool(
      'Bash',
      { command: 'quirky consult neon "x" && rm -rf build' },
      permissionOptions('perm-compound', 'tool-compound', new AbortController().signal)
    )
    expect(control.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'prompt' }))
  })

  it('never auto-approves a consult from a peer', async () => {
    installReadOnlySessionSource(() => ({ peerOf: peerOf(null) }))
    const control = callbacksFor()
    await expect(
      control.canUseTool(
        'Bash',
        { command: 'quirky consult fable "x"' },
        permissionOptions('perm-peer', 'tool-peer', new AbortController().signal)
      )
    ).resolves.toMatchObject({ behavior: 'deny' })
  })
})
