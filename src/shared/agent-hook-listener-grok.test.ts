import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  hasPendingAgentResultText,
  preparePendingGrokResultDiscovery
} from './agent-hook-listener/grok-result-discovery'
import {
  clearGrokSessionPathLookupCacheForTests,
  findGrokChatHistoryBySessionId
} from './grok-session-paths'
import {
  hookPane,
  PANE_KEY,
  readCapturedHooks,
  SCRIPT_ENVELOPE,
  trackTempDirs,
  writeJsonl
} from './agent-hook-listener-test-harness'

let pane: ReturnType<typeof hookPane>

beforeEach(() => {
  pane = hookPane('grok')
})

afterEach(() => {
  clearGrokSessionPathLookupCacheForTests()
  vi.unstubAllEnvs()
})

const send = (payload: Record<string, unknown>, envelope?: Record<string, unknown>) =>
  pane.post(payload, envelope)
const row = (payload: Record<string, unknown>) => pane.post(payload)?.payload
const prompted = (prompt: string, hookEventName = 'UserPromptSubmit') =>
  send({ hookEventName, prompt })

describe('shared agent-hook-listener', () => {
  const newDir = trackTempDirs('quirky-grok-')
  const assistant = (content: string) => ({ type: 'assistant', content })
  const writeChatHistory = (sessionDir: string, ...records: unknown[]) =>
    writeJsonl(join(sessionDir, 'chat_history.jsonl'), records)
  const sessionDirUnder = (sessionsRoot: string, cwd: string, sessionId: string) =>
    join(sessionsRoot, 'sessions', encodeURIComponent(cwd), sessionId)

  it('normalizes Grok hookEventName payloads and keeps prompt across tool events', () => {
    const prompt = send(
      { hookEventName: 'user_prompt_submit', prompt: 'run the check' },
      SCRIPT_ENVELOPE
    )
    expect(prompt?.payload).toMatchObject({
      state: 'working',
      prompt: 'run the check',
      agentType: 'grok'
    })

    const tool = send(
      {
        hookEventName: 'pre_tool_use',
        toolName: 'run_terminal_cmd',
        toolInput: { command: 'pnpm test' }
      },
      { tabId: 'tab-1' }
    )
    expect(tool?.payload).toMatchObject({
      state: 'working',
      prompt: 'run the check',
      agentType: 'grok',
      toolName: 'run_terminal_cmd',
      toolInput: 'pnpm test'
    })
  })

  it.each([
    [
      { tool_name: 'run_terminal_command', tool_input: { command: 'git status' } },
      'run_terminal_command',
      'git status'
    ],
    [
      {
        toolName: 'search_replace',
        toolInput: { path: 'src/app.ts', old_string: 'a', new_string: 'b' }
      },
      'search_replace',
      'src/app.ts'
    ]
  ])('previews Grok-native tool names: %j', (fields, toolName, toolInput) => {
    expect(row({ hookEventName: 'PreToolUse', ...fields })).toMatchObject({
      agentType: 'grok',
      state: 'working',
      toolName,
      toolInput
    })
  })

  it('maps Grok ask_user_question PreToolUse to waiting with interactivePrompt', () => {
    const questions = [
      { question: 'Ship to which region?', options: [{ label: 'us-east', description: 'US East' }] }
    ]
    const waiting = row({
      hookEventName: 'PreToolUse',
      tool_name: 'ask_user_question',
      tool_input: { questions }
    })
    const answered = row({
      hookEventName: 'post_tool_use',
      toolName: 'ask_user_question',
      toolInput: { questions },
      toolResponse: { selected: ['us-east'] }
    })
    expect(waiting).toMatchObject({
      agentType: 'grok',
      state: 'waiting',
      toolName: 'ask_user_question'
    })
    expect(waiting?.interactivePrompt).toContain('Ship to which region?')
    expect(answered).toMatchObject({
      agentType: 'grok',
      state: 'working',
      toolName: 'ask_user_question'
    })
    expect(answered?.interactivePrompt).toBeUndefined()
  })

  it('does not recreate a Grok question card on post_tool_use_failure', () => {
    const failed = row({
      hookEventName: 'post_tool_use_failure',
      toolName: 'ask_user_question',
      toolInput: { questions: [{ question: 'Retry?', options: ['yes', 'no'] }] },
      error: 'cancelled'
    })

    expect(failed?.state).toBe('working')
    expect(failed?.interactivePrompt).toBeUndefined()
  })

  it('surfaces the Grok tool-failure error and clears stale tool fields', () => {
    const build = { toolName: 'run_terminal_command', toolInput: { command: 'pnpm build' } }
    send({ hookEventName: 'pre_tool_use', ...build })
    const failed = row({
      hookEventName: 'post_tool_use_failure',
      ...build,
      error: 'command exited with code 1'
    })
    // Why: keeping toolName set would let the compact sidebar show the tool
    // instead of the failure text, hiding the error from the user.
    expect(failed).toMatchObject({
      state: 'working',
      lastAssistantMessage: 'command exited with code 1'
    })
    expect(failed?.toolName).toBeUndefined()
    expect(failed?.toolInput).toBeUndefined()
  })

  it('maps Grok StopFailure to done', () => {
    prompted('do work')
    expect(row({ hookEventName: 'StopFailure', error: 'api timeout' })).toMatchObject({
      agentType: 'grok',
      state: 'done',
      prompt: 'do work'
    })
  })

  it('strips Grok internal user_query wrapper before caching the prompt', () => {
    const prompt = prompted('<user_query>\nFind recent PR\n</user_query>', 'user_prompt_submit')
    expect(prompt?.payload.prompt).toBe('Find recent PR')

    const tool = row({
      hookEventName: 'pre_tool_use',
      toolName: 'web_search',
      toolInput: { query: 'recent PR' }
    })
    expect(tool?.prompt).toBe('Find recent PR')
  })

  it('strips Grok opening user_query wrapper even when the closing tag is absent', () => {
    const event = prompted('<user_query>Find recent PR', 'user_prompt_submit')
    expect(event?.payload.prompt).toBe('Find recent PR')
  })

  it('treats a Grok user_query prompt as an explicit user turn', () => {
    const event = prompted('<user_query>fix the bug</user_query>', 'user_prompt_submit')
    // Grok wraps the real typed prompt; the envelope is stripped but it stays explicit.
    expect(event?.payload.prompt).toBe('fix the bug')
    expect(event?.hasExplicitPrompt).toBe(true)
  })

  it('strips newline-heavy Grok user_query wrappers without regex matching', () => {
    const matchSpy = vi.spyOn(String.prototype, 'match')
    const promptText = 'Find recent PR\n'.repeat(300)
    const event = prompted(`<user_query>\n${promptText}</user_query>`, 'user_prompt_submit')

    expect(event?.payload.prompt).toContain('Find recent PR')
    expect(event?.payload.prompt).not.toContain('<user_query>')
    expect(event?.payload.prompt).not.toContain('</user_query>')
    const usedGrokWrapperMatch = matchSpy.mock.calls.some(
      ([pattern]) =>
        pattern instanceof RegExp &&
        pattern.source.startsWith('^<user_query>') &&
        pattern.source.includes('[\\s\\S]')
    )
    expect(usedGrokWrapperMatch).toBe(false)
  })

  it('maps Grok feedback notifications to waiting without overwriting the prompt', () => {
    prompted('ship it')
    const event = row({
      hookEventName: 'Notification',
      message: 'Grok needs your feedback to proceed'
    })
    expect(event).toMatchObject({ state: 'waiting', prompt: 'ship it', agentType: 'grok' })
  })

  it('ignores Grok routine permission prompt notifications during tool use', () => {
    prompted('ship it')
    send({ hookEventName: 'PreToolUse', toolName: 'Shell', toolInput: { command: 'echo hi' } })

    const event = send({
      hookEventName: 'Notification',
      notificationType: 'permission_prompt',
      message: 'Tool permission requested',
      level: 'info'
    })

    expect(event).toBeNull()
  })

  it('enriches Grok Stop from chat history despite a generic status message', () => {
    const tmpDir = newDir()
    const sessionId = '019e37f4-5135-7b63-a4ab-6d13aa6bf528'
    const cwd = join(tmpDir, 'workspace')
    vi.stubEnv('HOME', tmpDir)
    vi.stubEnv('USERPROFILE', tmpDir)
    writeChatHistory(
      sessionDirUnder(join(tmpDir, '.grok'), cwd, sessionId),
      { type: 'user', content: [{ type: 'text', text: 'hihi' }] },
      assistant('Hi! How can I help you today?')
    )
    prompted('hihi', 'user_prompt_submit')

    const payload = { hookEventName: 'Stop', sessionId, cwd, message: 'Session completed' }
    expect(hasPendingAgentResultText('grok', { paneKey: PANE_KEY, payload })).toBe(true)

    expect(row(payload)).toMatchObject({
      state: 'done',
      lastAssistantMessage: 'Hi! How can I help you today?'
    })
  })

  it('uses the hook envelope Grok home instead of the listener service environment', () => {
    const tmpDir = newDir()
    const hookGrokHome = join(tmpDir, 'hook-grok')
    const sessionId = '019e37f4-5135-7b63-a4ab-6d13aa6bf529'
    const cwd = join(tmpDir, 'workspace')
    vi.stubEnv('GROK_HOME', join(tmpDir, 'service-grok'))
    writeChatHistory(
      sessionDirUnder(hookGrokHome, cwd, sessionId),
      assistant('from effective Grok home')
    )

    const done = send({ hookEventName: 'Stop', sessionId, cwd }, { grokHome: hookGrokHome })

    expect(done?.payload.lastAssistantMessage).toBe('from effective Grok home')
  })

  it.each([
    'relative/grok-home',
    join(tmpdir(), 'x'.repeat(4096)),
    `${join(tmpdir(), 'grok-home')}\ninvalid`
  ])('ignores invalid hook-envelope Grok home %s', (grokHome) => {
    const tmpDir = newDir()
    const serviceGrokHome = join(tmpDir, 'service-grok')
    const sessionId = '019e37f4-5135-7b63-a4ab-6d13aa6bf530'
    const cwd = join(tmpDir, 'workspace')
    vi.stubEnv('GROK_HOME', serviceGrokHome)
    writeChatHistory(sessionDirUnder(serviceGrokHome, cwd, sessionId), assistant('fallback result'))

    const done = send({ hookEventName: 'Stop', sessionId, cwd }, { grokHome })

    expect(done?.payload.lastAssistantMessage).toBe('fallback result')
  })

  it('does not let Grok sessionId escape the chat-history directory', () => {
    const tmpDir = newDir()
    const cwd = join(tmpDir, 'workspace')
    vi.stubEnv('HOME', tmpDir)
    vi.stubEnv('USERPROFILE', tmpDir)
    writeChatHistory(join(tmpDir, '.grok', 'sessions', 'escaped'), assistant('should not leak'))

    const done = row({ hookEventName: 'Stop', sessionId: '../escaped', cwd })

    expect(done?.state).toBe('done')
    expect(done?.lastAssistantMessage).toBeUndefined()
  })

  it.each([
    ['019e37f4-5135-7b63-a4ab-6d13aa6bf528', true],
    ['../escape', false]
  ])('schedules Grok SessionEnd result discovery for session %s: %s', (sessionId, pending) => {
    const payload = { hookEventName: 'SessionEnd', sessionId, cwd: '/tmp/workspace' }
    expect(hasPendingAgentResultText('grok', { payload })).toBe(pending)
  })

  it('enriches a long-cwd Grok result after async discovery completes', async () => {
    const hookGrokHome = join(newDir(), 'hook-grok')
    const sessionId = '019e37f4-5135-7b63-a4ab-6d13aa6bf531'
    const cwd = `/${'long-workspace/'.repeat(30)}`
    const sessionDir = join(hookGrokHome, 'sessions', 'workspace-slug', sessionId)
    const chatHistory = writeChatHistory(sessionDir, assistant('from slug session'))
    const payload = { hookEventName: 'SessionEnd', sessionId, cwd }
    const body = { paneKey: PANE_KEY, grokHome: hookGrokHome, payload }

    const discovery = preparePendingGrokResultDiscovery('grok', body)
    expect(discovery).not.toBeNull()
    await discovery
    await expect(
      findGrokChatHistoryBySessionId(join(hookGrokHome, 'sessions'), sessionId)
    ).resolves.toBe(chatHistory)

    const done = send(payload, { grokHome: hookGrokHome })
    expect(done?.payload.lastAssistantMessage).toBe('from slug session')
  })
})

describe('Grok completion observations', () => {
  const capturedHooks = readCapturedHooks('grok-background-completion-hooks.jsonl')
  const captured = (predicate: (payload: Record<string, unknown>) => boolean) => {
    const hook = capturedHooks.find(predicate)
    if (!hook) {
      throw new Error('Captured Grok hook not found')
    }
    return hook
  }
  const session = { sessionId: 'session-1' }
  const submit = (promptId: string, prompt: string) =>
    send({ hookEventName: 'UserPromptSubmit', ...session, promptId, prompt })
  const turnEnd = (hookEventName: string, extra: Record<string, unknown>) =>
    row({ hookEventName, ...session, ...extra })
  const idlePrompt = { hookEventName: 'Notification', notificationType: 'idle_prompt' }

  it('keeps the captured pane working until the finite task follow-up settles', () => {
    const lead = row(
      captured(
        (hook) =>
          hook.hookEventName === 'stop' && hook.promptId === '8e3fbed9-8839-49a3-8078-0fc261228383'
      )
    )
    const followUp = row(
      captured(
        (hook) =>
          hook.hookEventName === 'stop' && String(hook.promptId).startsWith('task-completed-')
      )
    )

    expect(lead).toMatchObject({ state: 'working', workingMode: 'monitoring' })
    expect(followUp).toMatchObject({ state: 'done', workingMode: undefined })
  })

  it('marks the captured shutdown SessionEnd and trailing Stop as session boundaries', () => {
    const boundary = { state: 'done', sessionBoundary: true }
    expect(
      row(captured((hook) => hook.hookEventName === 'session_end' && hook.reason === 'shutdown'))
    ).toMatchObject(boundary)
    expect(
      row(
        captured(
          (hook) =>
            hook.hookEventName === 'stop' &&
            hook.reason === 'shutdown' &&
            !Object.hasOwn(hook, 'backgroundTasks')
        )
      )
    ).toMatchObject(boundary)
    expect(
      row({
        hookEventName: 'Stop',
        reason: 'shutdown',
        stopHookActive: true,
        backgroundTasks: [{ id: 'task-1', type: 'shell', status: 'running' }]
      })
    ).toMatchObject(boundary)
  })

  it('settles a lead StopFailure without requiring background inventory', () => {
    expect(
      row({
        hookEventName: 'StopFailure',
        error: 'server_error',
        errorDetails: 'upstream failed',
        lastAssistantMessage: 'The request failed.'
      })
    ).toMatchObject({ state: 'done' })
  })

  it('settles a lead StopCancelled as interrupted', () => {
    expect(
      row({
        hookEventName: 'StopCancelled',
        reason: 'user_interrupt',
        cancelledBy: 'user',
        cancelTrigger: 'stop_gesture',
        reasonDetails: 'user interrupted the turn',
        lastAssistantMessage: 'Stopped by user.'
      })
    ).toMatchObject({ state: 'done', interrupted: true, lastAssistantMessage: 'Stopped by user.' })
  })

  // Pins grok-events.ts: finite task predicate and sessionCrons omission; treating monitors/crons as finite must redden.
  it.each([
    {
      label: 'monitor-only',
      backgroundTasks: [
        { id: 'monitor-1', type: 'monitor', status: 'running', description: 'watch the build' }
      ],
      sessionCrons: []
    },
    {
      label: 'cron-only',
      backgroundTasks: [],
      sessionCrons: [
        { id: 'cron-1', schedule: 'every minute', recurring: true, prompt: 'check the build' }
      ]
    }
  ])('settles when outstanding work is $label', ({ backgroundTasks, sessionCrons }) => {
    const stop = { hookEventName: 'Stop', reason: 'end_turn', stopHookActive: false }
    expect(row({ ...stop, backgroundTasks, sessionCrons })?.state).toBe('done')
  })

  // Legacy Grok versions omit both fields, so only positive finite-work evidence may hold the row.
  it.each([
    {},
    { backgroundTasks: { unexpected: true } },
    { backgroundTasks: [{ type: 'future-task', status: 'running' }] },
    { backgroundTasks: [], stopHookActive: 'true' },
    { background_tasks: [], stop_hook_active: false }
  ])('fails open for unknown or legacy optional fields %#', (payload) => {
    const stop = { hookEventName: 'Stop', reason: 'end_turn', stopHookActive: false }
    expect(row({ ...stop, ...payload })?.state).toBe('done')
  })

  it('keeps ambiguous continuation Stops working and settles on the idle backstop', () => {
    submit('prompt-1', 'finish the request')
    const continuation = {
      promptId: 'prompt-1',
      reason: 'end_turn',
      backgroundTasks: [],
      stopHookActive: true
    }
    expect(turnEnd('Stop', continuation)?.state).toBe('working')
    expect(turnEnd('Stop', continuation)?.state).toBe('working')
    expect(row(idlePrompt)?.state).toBe('done')
  })

  it('keeps a starting finite task working until a later terminal observation', () => {
    expect(
      row({
        hookEventName: 'Stop',
        backgroundTasks: [{ id: 'task-1', type: 'shell', status: 'starting' }]
      })
    ).toMatchObject({ state: 'working', workingMode: 'monitoring' })
  })

  // Real Grok 1.0.41 Stop entry for a background `spawn_subagent`, identifiers dropped.
  const backgroundSubagent = {
    id: 'task-1',
    type: 'subagent',
    status: 'running',
    agentType: 'general-purpose',
    description: 'sleep then reply'
  }
  const backgroundShell = { id: 'task-2', type: 'shell', status: 'running', command: 'sleep 30' }

  it.each([
    { label: 'alone', backgroundTasks: [backgroundSubagent], stopHookActive: false },
    {
      label: 'beside a shell',
      backgroundTasks: [backgroundShell, backgroundSubagent],
      stopHookActive: false
    },
    {
      label: 'under an active stop hook',
      backgroundTasks: [backgroundSubagent],
      stopHookActive: true
    },
    {
      label: 'in the snake_case inventory',
      background_tasks: [{ id: 'task-1', type: 'subagent', status: 'running' }],
      stop_hook_active: false
    }
  ])(
    'keeps a background subagent that outlives the main agent working, not monitoring ($label)',
    ({ label: _label, ...fields }) => {
      const stop = row({ hookEventName: 'Stop', reason: 'end_turn', ...fields })
      expect(stop).toMatchObject({ state: 'working', mainAgent: { state: 'done' } })
      expect(stop?.workingMode).toBeUndefined()
    }
  )

  it('keeps a background subagent working past a cancel, and settles only at a session boundary', () => {
    const backgroundTasks = [backgroundSubagent]
    const cancelled = row({
      hookEventName: 'StopCancelled',
      reason: 'user_interrupt',
      backgroundTasks
    })
    expect(cancelled).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
    expect(cancelled?.interrupted).toBeUndefined()
    expect(row({ hookEventName: 'Stop', reason: 'shutdown', backgroundTasks })).toMatchObject({
      state: 'done',
      sessionBoundary: true
    })
  })

  it('uses only idle_prompt, not task_complete text, as the session-idle backstop', () => {
    const notification = (type: string) => row(captured((hook) => hook.notificationType === type))
    const taskComplete = notification('task_complete')
    const idle = notification('idle_prompt')
    const idleWithQuestionCopy = row({
      ...idlePrompt,
      message: 'Grok needs your feedback before the next prompt'
    })
    const agentError = row({
      hookEventName: 'Notification',
      notificationType: 'agent_error',
      message: 'The agent failed unexpectedly.',
      level: 'error'
    })

    expect(taskComplete).toBeUndefined()
    expect(idle?.state).toBe('done')
    expect(idleWithQuestionCopy?.state).toBe('done')
    expect(agentError).toBeUndefined()
  })

  it('ignores a delayed cancellation from the turn replaced by a newer prompt', () => {
    submit('prompt-old', 'old turn')
    submit('prompt-new', 'new turn')

    expect(
      turnEnd('StopCancelled', { promptId: 'prompt-old', reason: 'user_interrupt' })
    ).toBeUndefined()
    expect(turnEnd('Stop', { promptId: 'prompt-new', reason: 'end_turn' })?.state).toBe('done')
  })

  it('rejects an identified old turn end after an id-less replacement prompt', () => {
    submit('prompt-old', 'old turn')
    const replacement = submit('\u0000invalid', 'new turn')
    expect(replacement).toMatchObject({
      grokPromptBoundary: true,
      payload: { state: 'working', prompt: 'new turn' }
    })
    expect(replacement?.providerPromptId).toBeUndefined()

    expect(
      turnEnd('StopCancelled', { promptId: 'prompt-old', reason: 'user_interrupt' })
    ).toBeUndefined()
    expect(turnEnd('Stop', { reason: 'end_turn' })?.state).toBe('done')
  })

  it('carries the active Grok prompt boundary through hooks without ids', () => {
    const boundary = { providerPromptId: 'prompt-new', grokPromptBoundary: true }
    expect(submit('  prompt-new  ', 'new turn')).toMatchObject(boundary)
    expect(
      send({ hookEventName: 'PreToolUse', ...session, toolName: 'run_terminal_command' })
    ).toMatchObject(boundary)
  })

  it.each(['Stop', 'StopFailure', 'StopCancelled', 'SessionEnd'])(
    'ignores child-session %s events',
    (hookEventName) => {
      expect(
        row({
          hookEventName,
          subagentType: 'explore',
          promptId: 'child-prompt',
          lastAssistantMessage: 'child finished'
        })
      ).toBeUndefined()
    }
  )

  it('settles an unseen prompt id and a session-scoped idle event', () => {
    const cancel = { promptId: 'bash-mode-prompt', reason: 'user_interrupt' }
    expect(turnEnd('StopCancelled', cancel)?.state).toBe('done')
    expect(row(idlePrompt)?.state).toBe('done')
  })

  // Pins grok-events.ts: permission/question branch ordering; gating waiting notifications on background work must redden.
  it('leaves the real ask-user-question notification path ungated', () => {
    expect(
      row({
        hookEventName: 'Notification',
        notificationType: 'elicitation_dialog',
        message: 'User question requested',
        level: 'info'
      })
    ).toMatchObject({ state: 'waiting', agentType: 'grok' })
  })
})

describe('Grok background work that outlives a cancel', () => {
  // Grok 1.0.70 hooks captured around a confirmed Ctrl+C cancel; StopCancelled carries no backgroundTasks.
  const capturedHooks = readCapturedHooks('grok-cancel-background-hooks.jsonl')
  // Quirky's managed Grok hooks do not subscribe SubagentStart/SubagentStop.
  const UNSUBSCRIBED = new Set(['subagent_start', 'subagent_stop'])

  function replay(scenario: string, edit = (hooks: Record<string, unknown>[]) => hooks) {
    const sessions = new Set<string>()
    const rows = edit(
      capturedHooks.filter(
        (hook) => hook.scenario === scenario && !UNSUBSCRIBED.has(String(hook.hookEventName))
      )
    ).flatMap((hook) => {
      const event = pane.accept(hook)
      const published = event?.payload
      if (!published) {
        return []
      }
      sessions.add(String(event.providerSession?.id))
      const name = hook.subagentType
        ? `child ${String(hook.hookEventName)}`
        : String(hook.notificationType ?? hook.hookEventName)
      const status = [
        published.state,
        published.workingMode,
        published.interrupted ? 'interrupted' : undefined
      ]
      return [`${name}: ${status.filter(Boolean).join(' ')}`]
    })
    // A child's end restates the pane; resume must stay on the main session, never the subagent's.
    expect(sessions.size).toBe(1)
    return rows
  }

  it('keeps a kept-running subagent and shell visible until each reports its end', () => {
    expect(replay('continue-to-run')).toEqual([
      'user_prompt_submit: working',
      'pre_tool_use: working',
      'post_tool_use: working',
      'pre_tool_use: working',
      'post_tool_use: working',
      'pre_tool_use: working',
      'stop_cancelled: working',
      'idle_prompt: working',
      'child session_end: working monitoring',
      // Grok's own follow-up turn once the subagent finished.
      'user_prompt_submit: working',
      'pre_tool_use: working'
    ])
  })

  it('holds a cancelled turn on its shell until task_complete names it', () => {
    expect(replay('shell-only')).toEqual([
      'user_prompt_submit: working',
      'pre_tool_use: working',
      'post_tool_use: working',
      'pre_tool_use: working',
      'post_tool_use: working',
      'pre_tool_use: working',
      'stop_cancelled: working monitoring',
      'task_complete: done interrupted',
      'idle_prompt: done interrupted'
    ])
  })

  it('settles when "Stop running" ends the subagent with the cancel', () => {
    expect(replay('stop-running')).toEqual([
      'user_prompt_submit: working',
      'pre_tool_use: working',
      'post_tool_use: working',
      'pre_tool_use: working',
      'stop_cancelled: working',
      'child session_end: done interrupted',
      'idle_prompt: done interrupted'
    ])
  })

  it('lets a session that ended first stay settled when its subagent ends later', () => {
    const rows = replay('continue-to-run', (hooks) => {
      const childEnd = hooks.findIndex(
        (hook) => hook.subagentType && hook.hookEventName === 'session_end'
      )
      const { sessionId } = hooks[0]
      const mainEnd = { hook_event_name: 'SessionEnd', hookEventName: 'session_end', sessionId }
      return [...hooks.slice(0, childEnd), mainEnd, hooks[childEnd]]
    })
    expect(rows.at(-1)).toBe('session_end: done interrupted')
  })
})
