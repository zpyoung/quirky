import { beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { hasPendingAgentResultText } from './agent-hook-listener/grok-result-discovery'
import {
  hookPane,
  SCRIPT_ENVELOPE,
  trackTempDirs,
  writeJsonl
} from './agent-hook-listener-test-harness'

const userInput = (content: string) => ({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content })
const plannerReply = (content: string) => ({ source: 'MODEL', type: 'PLANNER_RESPONSE', content })
const runCommand = (CommandLine: string) => ({ name: 'run_command', args: { CommandLine } })

describe('shared agent-hook-listener', () => {
  const newDir = trackTempDirs('quirky-antigravity-')
  let pane: ReturnType<typeof hookPane>

  beforeEach(() => {
    pane = hookPane('antigravity')
  })

  const send = (hookEventName: string, payload?: unknown, envelope?: Record<string, unknown>) =>
    pane.post(payload, { hook_event_name: hookEventName, ...envelope })
  const transcript = (records: unknown[], name = 'transcript') =>
    writeJsonl(join(newDir(), `${name}.jsonl`), records)

  // Why (#15117): the Windows script posts stdin verbatim through curl, so an event that fires
  // without a payload arrives as `payload=""` (or with no `payload` key at all) rather than the
  // `{}` the POSIX script substitutes. Both transports must still produce the status transition.
  it.each([
    ['an empty payload', ''],
    ['a blank payload', '   '],
    ['a CRLF payload', '\r\n'],
    ['no payload key at all', undefined]
  ])('accepts an Antigravity event with %s', (_label, payload) => {
    const started = send('PreInvocation', payload, SCRIPT_ENVELOPE)
    expect(started?.payload).toMatchObject({ state: 'working', agentType: 'antigravity' })
  })

  it('still drops an Antigravity event whose payload is malformed rather than empty', () => {
    expect(send('PreInvocation', '{"prompt":')).toBeNull()
  })

  // Why: the empty-payload allowance is Antigravity's documented policy, not a global one —
  // every other source must keep rejecting a body it cannot parse.
  it.each(['', undefined])(
    'does not extend the empty-payload allowance to other sources: %j',
    (payload) => {
      const gemini = hookPane('gemini')
      expect(gemini.post(payload, { hook_event_name: 'BeforeAgent' })).toBeNull()
    }
  )

  it('normalizes Antigravity invocation and tool hooks', () => {
    const started = send('PreInvocation', { prompt: 'run tests' }, SCRIPT_ENVELOPE)
    expect(started?.payload).toMatchObject({
      state: 'working',
      prompt: 'run tests',
      agentType: 'antigravity'
    })

    const tool = send('PreToolUse', { toolCall: runCommand('pnpm test') }, { tabId: 'tab-1' })
    expect(tool?.payload).toMatchObject({
      state: 'working',
      prompt: 'run tests',
      agentType: 'antigravity',
      toolName: 'run_command',
      toolInput: 'pnpm test'
    })
  })

  // Why: Antigravity can invoke managed hooks without stdin. The wrapper posts `{}` in that case,
  // and the event name is still enough to keep the visible status alive.
  it('normalizes Antigravity events even when the hook body is empty', () => {
    expect(send('PreInvocation', {})?.payload).toMatchObject({
      state: 'working',
      prompt: '',
      agentType: 'antigravity'
    })
  })

  it('reads Antigravity user requests from the transcript', () => {
    const transcriptPath = transcript([
      userInput(
        '<USER_REQUEST>\nFix the failing test\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nignored\n</ADDITIONAL_METADATA>'
      )
    ])

    const started = send('PreInvocation', { transcriptPath })

    expect(started?.payload).toMatchObject({
      state: 'working',
      prompt: 'Fix the failing test',
      agentType: 'antigravity'
    })
    expect(started?.hasExplicitPrompt).toBe(true)
  })

  it('reads newline-heavy Antigravity user requests without wrapper regex matching', () => {
    const matchSpy = vi.spyOn(String.prototype, 'match')
    const requestText = 'Fix the failing test\n'.repeat(300)
    const transcriptPath = transcript([userInput(`<USER_REQUEST>\n${requestText}</USER_REQUEST>`)])

    const started = send('PreInvocation', { transcriptPath })

    expect(started?.payload.prompt).toContain('Fix the failing test')
    expect(started?.payload.prompt).not.toContain('<USER_REQUEST>')
    expect(started?.payload.prompt).not.toContain('</USER_REQUEST>')
    const usedRequestWrapperMatch = matchSpy.mock.calls.some(
      ([pattern]) =>
        pattern instanceof RegExp &&
        pattern.source.includes('<USER_REQUEST>') &&
        pattern.source.includes('[\\s\\S]')
    )
    expect(usedRequestWrapperMatch).toBe(false)
  })

  it('keeps the cached Antigravity prompt instead of rescanning the transcript', () => {
    const request = (text: string) => userInput(`<USER_REQUEST>\n${text}\n</USER_REQUEST>`)
    const transcriptPath = transcript([request('First request')])
    expect(send('PreInvocation', { transcriptPath })?.payload.prompt).toBe('First request')

    writeJsonl(transcriptPath, [request('First request'), request('Second request')])
    const tool = send('PostToolUse', { transcriptPath, toolCall: { name: 'run_command' } })

    expect(tool?.payload.prompt).toBe('First request')
  })

  it.each([
    ['ask_question', { Prompt: 'Which path should I use?' }, 'Which path should I use?'],
    ['ask_permission', { Action: 'run command', Target: 'pnpm lint' }, 'run command']
  ])('maps the Antigravity %s feedback tool to waiting', (name, args, toolInput) => {
    expect(send('PreToolUse', { toolCall: { name, args } })?.payload).toMatchObject({
      state: 'waiting',
      agentType: 'antigravity',
      toolName: name,
      toolInput
    })
  })

  it('resets Antigravity tool state on a new invocation', () => {
    send('PreToolUse', { toolCall: runCommand('pnpm test') })

    const nextTurn = send('PreInvocation', { prompt: 'new task' })

    expect(nextTurn?.payload).toMatchObject({
      state: 'working',
      prompt: 'new task',
      agentType: 'antigravity'
    })
    expect(nextTurn?.payload.toolName).toBeUndefined()
    expect(nextTurn?.payload.toolInput).toBeUndefined()
  })

  it('normalizes Antigravity Stop hooks and reads final text from the transcript', () => {
    const transcriptPath = transcript([
      { source: 'USER', type: 'REQUEST', content: 'hi' },
      plannerReply('Antigravity is wired up.')
    ])

    expect(send('Stop', { fullyIdle: true, transcriptPath })?.payload).toMatchObject({
      state: 'done',
      prompt: 'hi',
      agentType: 'antigravity',
      lastAssistantMessage: 'Antigravity is wired up.'
    })
  })

  it('keeps Antigravity Stop working while fullyIdle is false', () => {
    const event = send('Stop', { fullyIdle: false })

    expect(event?.payload).toMatchObject({ state: 'working', agentType: 'antigravity' })
    expect(event?.payload.mainAgent).toBeUndefined()
  })

  it('keeps Antigravity tool hooks active after a non-idle Stop for the same transcript', () => {
    const transcriptPath = '/tmp/antigravity-non-idle-transcript.jsonl'
    expect(send('Stop', { transcriptPath, fullyIdle: false })?.payload.state).toBe('working')

    const nextTool = send('PostToolUse', { transcriptPath, toolCall: runCommand('pwd') })

    expect(nextTool?.payload).toMatchObject({
      state: 'working',
      agentType: 'antigravity',
      toolName: 'run_command',
      toolInput: 'pwd'
    })
  })

  it('ignores late Antigravity tool hooks after a completed Stop for the same transcript', () => {
    const transcriptPath = '/tmp/antigravity-transcript.jsonl'
    expect(send('Stop', { transcriptPath, fullyIdle: true })?.payload.state).toBe('done')

    expect(send('PostToolUse', { transcriptPath, toolCall: runCommand('pwd') })).toBeNull()
  })

  // Event order captured from agy 1.4.7 running an in-process invoke_subagent (#17650).
  it('keeps an Antigravity parent working until its own idle Stop when a subagent finishes', () => {
    const conversation = (name: string, request: string, reply: string) =>
      transcript([userInput(request), plannerReply(reply)], name)
    const parent = {
      conversationId: 'parent-conversation',
      lastUserInput: 'translate',
      transcriptPath: conversation('parent', 'translate', 'Parent final report')
    }
    const child = {
      conversationId: 'child-conversation',
      lastUserInput: '',
      transcriptPath: conversation('child', 'translate to fr', 'Subagent report')
    }
    const subagentCall = { name: 'invoke_subagent', args: { TypeName: 'self', Prompt: 'fr' } }
    const payloadOf = (hookEventName: string, payload: Record<string, unknown>) =>
      send(hookEventName, payload)?.payload ?? null

    const events = [
      payloadOf('PreInvocation', parent),
      payloadOf('PreToolUse', { ...parent, toolCall: subagentCall }),
      payloadOf('PostToolUse', { ...parent, toolCall: subagentCall }),
      payloadOf('PreInvocation', child),
      payloadOf('Stop', { ...parent, fullyIdle: false }),
      payloadOf('PostInvocation', child),
      payloadOf('Stop', { ...child, fullyIdle: true }),
      payloadOf('PreInvocation', parent)
    ]
    expect(events.map((event) => event?.state ?? null)).toEqual([
      'working',
      'working',
      'working',
      null,
      'working',
      null,
      null,
      'working'
    ])
    // Held open for helpers, so the terminal's done for the parent's turn cannot settle it.
    expect(events[4]?.mainAgent?.state).toBe('done')

    expect(payloadOf('Stop', { ...parent, fullyIdle: true })).toMatchObject({
      state: 'done',
      lastAssistantMessage: 'Parent final report'
    })
    expect(payloadOf('PostToolUse', { ...parent, toolCall: subagentCall })).toBeNull()
    expect(payloadOf('PreInvocation', parent)?.state).toBe('working')
    const nextStop = payloadOf('Stop', { ...parent, fullyIdle: false })
    expect(nextStop?.state).toBe('working')
    expect(nextStop?.mainAgent).toBeUndefined()
    const next = { conversationId: 'next-conversation', lastUserInput: 'next' }
    expect(payloadOf('PreInvocation', next)?.state).toBe('working')
  })

  it('tracks a new Antigravity conversation after the parent exits mid-subagent', () => {
    const stateOf = (hookEventName: string, payload: Record<string, unknown>) =>
      send(hookEventName, payload)?.payload.state ?? null
    const parent = { conversationId: 'parent-conversation', lastUserInput: 'translate' }
    stateOf('PreInvocation', parent)
    stateOf('PreToolUse', { ...parent, toolCall: { name: 'invoke_subagent', args: {} } })
    expect(stateOf('PreInvocation', { conversationId: 'child', lastUserInput: '' })).toBeNull()

    // agy was quit mid-subagent, so no idle Stop ever closed the parent; the user relaunched it.
    const next = { conversationId: 'next-conversation', lastUserInput: 'hello' }
    expect([
      stateOf('PreInvocation', next),
      stateOf('PreToolUse', { ...next, toolCall: { name: 'ask_question', args: {} } }),
      stateOf('Stop', { ...next, fullyIdle: true })
    ]).toEqual(['working', 'waiting', 'done'])
  })

  const transcriptPath = '/tmp/antigravity-transcript.jsonl'

  it.each([
    ['only a transcript', true, { transcriptPath }],
    ['the final message', false, { transcriptPath, last_assistant_message: 'done' }],
    ['helpers still running', false, { fullyIdle: false, transcriptPath }]
  ])('reads an Antigravity Stop carrying %s as pending result text: %s', (_l, pending, payload) => {
    expect(hasPendingAgentResultText('antigravity', { hook_event_name: 'Stop', payload })).toBe(
      pending
    )
  })

  it('lets Copilot Stop consume a generic message without scheduling transcript retry', () => {
    expect(
      hasPendingAgentResultText('copilot', {
        payload: {
          hookEventName: 'Stop',
          message: 'Copilot final response',
          transcript_path: '/tmp/copilot-transcript.jsonl'
        }
      })
    ).toBe(false)
  })
})
