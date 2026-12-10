import type { CanUseTool, PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it, vi } from 'vitest'
import { isRecord } from '../../shared/agent-status-child-work-value-guards'
import {
  ClaudeControlRequestError,
  ClaudeControlRequestTimeoutError
} from './claude-agent-sdk-control-requests'
import { claudeUserMessageWasProvablyUnwritten } from './claude-agent-sdk-user-message-queue'
import { createClaudeKeptRelayProtocol } from './claude-kept-relay-protocol'
import type { ClaudeStreamJsonConnectionHandlers } from './claude-stream-json-connection'

function drainMicrotasks(): Promise<void> {
  const next = Promise.withResolvers<void>()
  setImmediate(next.resolve)
  return next.promise
}

function wire(
  handlers: ClaudeStreamJsonConnectionHandlers = {},
  finishWrite?: (index: number) => Promise<void>
) {
  const lines: string[] = []
  const protocol = createClaudeKeptRelayProtocol({
    handlers,
    write: async (line) => {
      const index = lines.push(line) - 1
      await finishWrite?.(index)
    }
  })
  const written = (): unknown[] => lines.map((line): unknown => JSON.parse(line))
  const idAt = (index: number): string => {
    const frame: unknown = JSON.parse(lines[index] ?? 'null')
    if (
      !isRecord(frame) ||
      frame.type !== 'control_request' ||
      typeof frame.request_id !== 'string'
    ) {
      throw new Error(`expected a control request at index ${index}`)
    }
    return frame.request_id
  }
  return { ...protocol, lines, written, idAt }
}

function success(request_id: string, response: unknown) {
  return { type: 'control_response', response: { subtype: 'success', request_id, response } }
}

function refusal(request_id: string, error: string) {
  return { type: 'control_response', response: { subtype: 'error', request_id, error } }
}

function permission(request_id: string) {
  return {
    type: 'control_request',
    request_id,
    request: {
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      tool_use_id: `tool-${request_id}`,
      input: { command: 'echo hello' },
      agent_id: 'subagent',
      blocked_path: '/workspace',
      matched_ask_rule: { source: 'projectSettings', tool_name: 'Bash', rule_content: 'echo *' }
    }
  }
}

function user(uuid: string) {
  return {
    type: 'user',
    uuid,
    session_id: 'kept-session',
    parent_tool_use_id: null,
    priority: 'now',
    message: { role: 'user', content: [{ type: 'text', text: 'next message' }] }
  }
}

describe('adopted Claude stream-json', () => {
  it('reuses the cached initialize for startup and the model catalog without writing one', async () => {
    const delivered: unknown[] = []
    const rig = wire({ onMessage: (message) => delivered.push(message) })
    const initialization = rig.control.initializationResult()
    const models = [{ value: 'sonnet', displayName: 'Live Sonnet' }]
    const cached = { models, account: { tokenSource: 'oauth' } }
    rig.accept(success('old-settings', { models: [] }), 'data')
    rig.accept(success('old-initialize', cached), 'initialize')
    rig.accept(success('old-initialize', cached), 'data')
    rig.accept({ type: 'keep_alive' }, 'data')
    rig.accept({ type: 'transcript_mirror' }, 'data')
    const assistant = { type: 'assistant', uuid: 'already-running' }
    rig.accept(assistant, 'data')

    await expect(initialization).resolves.toEqual(cached)
    await expect(rig.control.initializationResult()).resolves.toEqual(cached)
    await expect(rig.control.supportedModels()).resolves.toEqual(models)
    expect(delivered).toEqual([assistant])
    expect(rig.lines).toEqual([])
  })

  it('preserves an initialize refusal rather than treating it as a ready child', async () => {
    const rig = wire()
    rig.accept(refusal('old-initialize', 'Claude is not signed in'), 'initialize')

    await expect(rig.control.initializationResult()).rejects.toMatchObject({
      name: 'ClaudeControlRequestError',
      subtype: 'initialize',
      message: 'Claude is not signed in'
    })
    expect(rig.lines).toEqual([])
  })

  it('answers live and still-owed permissions exactly once across replay duplicates', async () => {
    const live = Promise.withResolvers<PermissionResult>()
    const kept = Promise.withResolvers<PermissionResult>()
    const canUseTool = vi.fn<CanUseTool>((_name, _input, { requestId }) =>
      requestId === 'live' ? live.promise : kept.promise
    )
    const rig = wire({ canUseTool })
    rig.accept(permission('live'), 'data')
    rig.accept(permission('live'), 'pending')
    rig.accept(permission('held'), 'pending')
    expect(canUseTool.mock.calls).toEqual([
      [
        'Bash',
        { command: 'echo hello' },
        expect.objectContaining({
          requestId: 'live',
          toolUseID: 'tool-live',
          agentID: 'subagent',
          blockedPath: '/workspace',
          matchedAskRule: { source: 'projectSettings', toolName: 'Bash', ruleContent: 'echo *' }
        })
      ],
      [
        'Bash',
        { command: 'echo hello' },
        expect.objectContaining({ requestId: 'held', toolUseID: 'tool-held' })
      ]
    ])

    kept.resolve({ behavior: 'deny', message: 'not this time' })
    live.resolve({ behavior: 'allow', updatedInput: { command: 'echo edited' } })
    await drainMicrotasks()
    rig.accept(permission('held'), 'data')
    rig.accept(permission('live'), 'pending')
    await drainMicrotasks()

    expect(rig.written()).toEqual([
      success('held', { behavior: 'deny', message: 'not this time', toolUseID: 'tool-held' }),
      success('live', {
        behavior: 'allow',
        updatedInput: { command: 'echo edited' },
        toolUseID: 'tool-live'
      })
    ])
    expect(canUseTool).toHaveBeenCalledTimes(2)
  })

  it('answers dialogs through the handler and rejects malformed or unsupported controls', async () => {
    const onUserDialog = vi.fn<NonNullable<ClaudeStreamJsonConnectionHandlers['onUserDialog']>>(
      async () => ({ behavior: 'cancelled' })
    )
    const canUseTool = vi.fn<CanUseTool>(async () => ({ behavior: 'allow', updatedInput: {} }))
    const rig = wire({ canUseTool, onUserDialog })
    rig.accept(
      {
        type: 'control_request',
        request_id: 'dialog',
        request: {
          subtype: 'request_user_dialog',
          dialog_kind: 'auth',
          payload: { text: 'Sign in' },
          tool_use_id: 'tool-dialog'
        }
      },
      'pending'
    )
    rig.accept(
      { type: 'control_request', request_id: 'unknown', request: { subtype: 'hook_callback' } },
      'data'
    )
    rig.accept(
      { type: 'control_request', request_id: 'malformed', request: { subtype: 'can_use_tool' } },
      'data'
    )
    await drainMicrotasks()

    expect(onUserDialog).toHaveBeenCalledWith(
      { dialogKind: 'auth', payload: { text: 'Sign in' }, toolUseID: 'tool-dialog' },
      { signal: expect.any(AbortSignal), requestId: 'dialog' }
    )
    expect(canUseTool).not.toHaveBeenCalled()
    expect(rig.written()).toHaveLength(3)
    expect(rig.written()).toEqual(
      expect.arrayContaining([
        success('dialog', { behavior: 'cancelled' }),
        refusal('unknown', 'unsupported Claude control request: hook_callback'),
        refusal('malformed', 'cannot handle Claude tool permission request')
      ])
    )
  })

  it('correlates concurrent control replies and distinguishes a CLI refusal from success', async () => {
    const rig = wire()
    const stopped = rig.control.interrupt({ cancelQueued: true })
    const cancelled = rig.control.cancelAsyncMessage('queued-message')
    const settings = rig.control.getSettings().catch((error: unknown) => error)
    const context = rig.control.getContextUsage()
    await drainMicrotasks()
    expect(rig.written()).toMatchObject([
      { request: { subtype: 'interrupt', cancel_queued: true } },
      { request: { subtype: 'cancel_async_message', message_uuid: 'queued-message' } },
      { request: { subtype: 'get_settings' } },
      { request: { subtype: 'get_context_usage' } }
    ])
    const ids = [rig.idAt(0), rig.idAt(1), rig.idAt(2), rig.idAt(3)] as const
    const [stopId, cancelId, settingsId, contextId] = ids
    expect(new Set(ids).size).toBe(4)
    const interrupt = { still_queued: ['another-message'], cancelled: ['withdrawn-message'] }
    rig.accept(success('old-app', { cancelled: false }), 'data')
    rig.accept(success(contextId, { tokens: 83 }), 'data')
    rig.accept(refusal(settingsId, 'settings unavailable'), 'data')
    rig.accept(success(cancelId, { cancelled: true }), 'data')
    rig.accept(success(stopId, interrupt), 'data')

    await expect(stopped).resolves.toEqual(interrupt)
    await expect(cancelled).resolves.toBe(true)
    const rejected = await settings
    expect(rejected).toBeInstanceOf(ClaudeControlRequestError)
    expect(rejected).toMatchObject({ subtype: 'get_settings', message: 'settings unavailable' })
    await expect(context).resolves.toEqual({ tokens: 83 })
  })

  it('drops late replies after a control deadline without settling a newer request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const rig = wire()
      const expired = rig.control.getSettings({ timeoutMs: 10 }).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(10)
      expect(await expired).toBeInstanceOf(ClaudeControlRequestTimeoutError)

      const fresh = rig.control.getSettings()
      await drainMicrotasks()
      rig.accept(success(rig.idAt(0), { old: true }), 'data')
      rig.accept(success(rig.idAt(1), { current: true }), 'data')
      await expect(fresh).resolves.toEqual({ current: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts cancelled and ended prompts without answering late callback results', async () => {
    const answer = Promise.withResolvers<PermissionResult>()
    const canUseTool = vi.fn<CanUseTool>(() => answer.promise)
    const rig = wire({ canUseTool })
    const init = rig.control.initializationResult().catch((error: unknown) => error)
    const control = rig.control.stopTask('task-live').catch((error: unknown) => error)
    rig.accept(permission('cancelled'), 'data')
    rig.accept({ type: 'control_cancel_request', request_id: 'cancelled' }, 'data')
    rig.accept(permission('cancelled'), 'pending')
    rig.accept(permission('ended'), 'pending')
    const [cancelled, ended] = canUseTool.mock.calls.map((args) => args[2].signal)
    expect(cancelled?.aborted).toBe(true)
    expect(ended?.aborted).toBe(false)
    await drainMicrotasks()

    const failure = new Error('relay ended')
    rig.end(failure)
    rig.accept(permission('after-end'), 'data')
    expect(ended?.aborted).toBe(true)
    expect(ended?.reason).toBe(failure)
    answer.resolve({ behavior: 'allow', updatedInput: {} })
    await drainMicrotasks()

    await expect(init).resolves.toBe(failure)
    await expect(control).resolves.toBe(failure)
    await expect(rig.control.getSettings()).rejects.toBe(failure)
    expect(canUseTool).toHaveBeenCalledTimes(2)
    expect(rig.written()).toMatchObject([
      { request: { subtype: 'stop_task', task_id: 'task-live' } }
    ])
  })

  it('writes each authorized user message in order and waits for its write acknowledgement', async () => {
    const allowFirst = Promise.withResolvers<void>()
    const finishFirst = Promise.withResolvers<void>()
    const rig = wire({}, (index) => (index === 0 ? finishFirst.promise : Promise.resolve()))
    const authorizeSecond = vi.fn(async () => {})
    const first = user('first')
    const second = user('second')
    const acknowledged = vi.fn()
    const sentFirst = rig.send(first, () => allowFirst.promise).then(acknowledged)
    const sentSecond = rig.send(second, authorizeSecond)
    await drainMicrotasks()
    expect(rig.lines).toEqual([])
    expect(authorizeSecond).not.toHaveBeenCalled()

    allowFirst.resolve()
    await drainMicrotasks()
    expect(rig.lines).toEqual([`${JSON.stringify(first)}\n`])
    expect(acknowledged).not.toHaveBeenCalled()
    expect(authorizeSecond).not.toHaveBeenCalled()

    finishFirst.resolve()
    await Promise.all([sentFirst, sentSecond])
    expect(rig.lines).toEqual([`${JSON.stringify(first)}\n`, `${JSON.stringify(second)}\n`])
    expect(acknowledged).toHaveBeenCalledOnce()
    expect(authorizeSecond).toHaveBeenCalledOnce()
  })

  it('distinguishes a lost write acknowledgement from a user message that never left the queue', async () => {
    const finishFirst = Promise.withResolvers<void>()
    const rig = wire({}, () => finishFirst.promise)
    const inFlight = rig.send(user('in-flight')).catch((error: unknown) => error)
    await drainMicrotasks()
    const queued = rig.send(user('queued')).catch((error: unknown) => error)
    rig.end(new Error('relay disappeared before write receipt'))

    const [ambiguous, unwritten] = await Promise.all([inFlight, queued])
    expect(ambiguous).toBeInstanceOf(Error)
    expect(claudeUserMessageWasProvablyUnwritten(ambiguous)).toBe(false)
    expect(claudeUserMessageWasProvablyUnwritten(unwritten)).toBe(true)
    finishFirst.resolve()
    await drainMicrotasks()
    expect(rig.written()).toEqual([user('in-flight')])
  })
})
