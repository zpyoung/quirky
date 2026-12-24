// Grok 1.0.70: Esc never cancels and Ctrl+C can open a stop dialog; only StopCancelled reports a cancel.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from './server'
import { AgentSessionTransitionRecorder } from '../stats/agent-session-transition-recorder'
import * as agentHookListener from '../../shared/agent-hook-listener/grok-result-discovery'
import { PANE } from './server.test-fixtures'
import {
  disposeHookRig,
  hookPoster,
  jsonl,
  paneRow,
  pressKey,
  startHookServer,
  tempDir
} from './server-hook-rig.test-fixture'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({
  getCohortAtEmit: () => ({ nth_repo_added: 2 })
}))

beforeEach(() => _internals.resetCachesForTests())

afterEach(() => {
  disposeHookRig()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function relayGrok(
  server: AgentHookServer,
  turn: Omit<Parameters<AgentHookServer['ingestRemote']>[0], 'paneKey'>
): void {
  server.ingestRemote(
    {
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      source: 'grok',
      providerSession: { key: 'session_id', id: 'session-1' },
      ...turn
    },
    'conn-1'
  )
}

function row(server: AgentHookServer) {
  const entry = paneRow(server)
  if (!entry) {
    throw new Error('the pane has no row')
  }
  return entry
}

/** Holds Grok result discovery open until the returned release is called. */
function holdDiscovery(): () => void {
  const { promise, resolve } = Promise.withResolvers<void>()
  vi.spyOn(agentHookListener, 'preparePendingGrokResultDiscovery').mockReturnValue(promise)
  return () => resolve()
}

describe('Grok background status ownership', () => {
  it('keeps the host-owned row working while finite background work remains', async () => {
    const server = await startHookServer()
    const post = hookPoster(server, 'grok')
    await post({
      hookEventName: 'user_prompt_submit',
      sessionId: 'session-1',
      promptId: 'prompt-1',
      prompt: 'run a background task'
    })
    await post({
      hookEventName: 'stop',
      sessionId: 'session-1',
      promptId: 'prompt-1',
      reason: 'end_turn',
      stopHookActive: false,
      backgroundTasks: [{ id: 'task-1', type: 'shell', status: 'running' }]
    })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        state: 'working',
        workingMode: 'monitoring',
        agentType: 'grok'
      })
    ])

    await post({
      hookEventName: 'user_prompt_submit',
      sessionId: 'session-1',
      promptId: 'task-completed-task-1',
      prompt: 'the background task completed'
    })
    await post({
      hookEventName: 'stop',
      sessionId: 'session-1',
      promptId: 'task-completed-task-1',
      reason: 'end_turn',
      stopHookActive: false,
      backgroundTasks: []
    })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE, state: 'done', agentType: 'grok' })
    ])
  })

  it.each([
    {
      label: 'a background subagent',
      task: { id: 'task-1', type: 'subagent', status: 'running', agentType: 'general-purpose' },
      workingMode: undefined,
      countsAfterMainAgentStops: true
    },
    {
      label: 'a background shell',
      task: { id: 'task-1', type: 'shell', status: 'running', command: 'sleep 30' },
      workingMode: 'monitoring',
      countsAfterMainAgentStops: false
    }
  ])(
    'counts agent time after the main agent stops only for $label',
    async ({ task, workingMode, countsAfterMainAgentStops }) => {
      const sink = { onAgentStart: vi.fn(), onAgentStop: vi.fn() }
      const recorder = new AgentSessionTransitionRecorder(sink)
      const server = await startHookServer()
      const post = hookPoster(server, 'grok')
      server.subscribeEnrichedStatus((enriched) => recorder.onStatus(enriched))
      await post({
        hookEventName: 'user_prompt_submit',
        sessionId: 'session-1',
        promptId: 'prompt-1',
        prompt: 'start background work'
      })
      await post({
        hookEventName: 'stop',
        sessionId: 'session-1',
        promptId: 'prompt-1',
        reason: 'end_turn',
        stopHookActive: false,
        backgroundTasks: [task]
      })

      expect(sink.onAgentStart).toHaveBeenCalledTimes(1)
      expect(sink.onAgentStop).toHaveBeenCalledTimes(countsAfterMainAgentStops ? 0 : 1)
      const [row] = server.getStatusSnapshot()
      expect(row).toMatchObject({ state: 'working', mainAgent: { state: 'done' } })
      expect(row?.workingMode).toBe(workingMode)

      await post({
        hookEventName: 'user_prompt_submit',
        sessionId: 'session-1',
        promptId: 'task-completed-task-1',
        prompt: 'the background task completed'
      })
      await post({
        hookEventName: 'stop',
        sessionId: 'session-1',
        promptId: 'task-completed-task-1',
        reason: 'end_turn',
        stopHookActive: false,
        backgroundTasks: []
      })
      // The subagent's span stays one session; the shell's wake-up turn is a second one.
      expect(sink.onAgentStart).toHaveBeenCalledTimes(countsAfterMainAgentStops ? 1 : 2)
      expect(sink.onAgentStop).toHaveBeenCalledTimes(countsAfterMainAgentStops ? 1 : 2)
    }
  )

  it('rejects a delayed remote cancellation from the turn replaced by a newer prompt', () => {
    const server = new AgentHookServer()
    relayGrok(server, {
      hookEventName: 'UserPromptSubmit',
      providerPromptId: 'prompt-new',
      payload: { state: 'working', prompt: 'new turn', agentType: 'grok' }
    })
    relayGrok(server, {
      hookEventName: 'StopCancelled',
      providerPromptId: 'prompt-old',
      payload: {
        state: 'done',
        prompt: 'old turn',
        agentType: 'grok',
        interrupted: true
      }
    })

    expect(server._getStateForTests().lastStatusByPaneKey.get(PANE)).toMatchObject({
      providerPromptId: 'prompt-new',
      payload: { state: 'working', prompt: 'new turn' }
    })
  })

  it('retains an id-less Grok turn fence across status hydration', async () => {
    const userDataPath = tempDir('quirky-grok-status-')
    const firstServer = await startHookServer({ env: 'production', userDataPath })
    relayGrok(firstServer, {
      hookEventName: 'UserPromptSubmit',
      grokPromptBoundary: true,
      payload: { state: 'working', prompt: 'new turn', agentType: 'grok' }
    })
    firstServer.flushStatusPersistSync()
    firstServer.stop()

    const restoredServer = await startHookServer({ env: 'production', userDataPath })
    relayGrok(restoredServer, {
      hookEventName: 'StopCancelled',
      providerPromptId: 'prompt-old',
      payload: {
        state: 'done',
        prompt: 'old turn',
        agentType: 'grok',
        interrupted: true
      }
    })

    expect(restoredServer._getStateForTests().lastStatusByPaneKey.get(PANE)).toMatchObject({
      grokPromptBoundary: true,
      payload: { state: 'working', prompt: 'new turn' }
    })

    relayGrok(restoredServer, {
      hookEventName: 'Stop',
      grokPromptBoundary: true,
      payload: { state: 'done', prompt: 'new turn', agentType: 'grok' }
    })
    expect(restoredServer.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'done', prompt: 'new turn', agentType: 'grok' })
    ])
  })
})

describe('a Grok keypress never decides a cancel', () => {
  it('refuses Esc and Ctrl+C on a working Grok turn', async () => {
    const server = await startHookServer()
    const post = hookPoster(server, 'grok', { sessionId: 'session-1' })
    await post({
      hookEventName: 'user_prompt_submit',
      promptId: 'prompt-1',
      prompt: 'run the tests'
    })
    const working = row(server)
    expect(working).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })

    expect(pressKey(server, 'plain-escape')).toBe(false)
    expect(pressKey(server, 'ctrl-c')).toBe(false)
    expect(row(server)).toEqual(working)
  })
})

describe('AgentHookServer Grok discovery retries', () => {
  it('waits for delayed discovery beyond the transcript retry window', async () => {
    const releaseDiscovery = holdDiscovery()
    const root = tempDir('quirky-grok-delayed-discovery-')
    const sessionId = '019e37f4-5135-7b63-a4ab-6d13aa6bf532'
    const cwd = join(root, 'workspace')
    const sessionDir = join(root, '.grok', 'sessions', encodeURIComponent(cwd), sessionId)
    mkdirSync(sessionDir, { recursive: true })
    const history = join(sessionDir, 'chat_history.jsonl')
    writeFileSync(history, '')
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    const server = await startHookServer()
    const post = hookPoster(server, 'grok')
    const listener = vi.fn()
    server.setListener(listener)

    await post({ hookEventName: 'UserPromptSubmit', prompt: 'delayed result' })
    await post({ hookEventName: 'Stop', sessionId, cwd })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(listener.mock.calls.at(-1)?.[0].payload.lastAssistantMessage).toBeUndefined()

    writeFileSync(history, jsonl({ type: 'assistant', content: 'Found after discovery.' }))
    releaseDiscovery()

    await vi.waitFor(() => {
      expect(listener.mock.calls.at(-1)?.[0].payload.lastAssistantMessage).toBe(
        'Found after discovery.'
      )
    })
  })

  it('does not overwrite a newer same-text prompt when delayed discovery completes', async () => {
    const releaseDiscovery = holdDiscovery()
    const root = tempDir('quirky-grok-stale-discovery-')
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    const server = await startHookServer()
    const post = hookPoster(server, 'grok')
    await post({ hookEventName: 'UserPromptSubmit', prompt: 'old prompt' })
    await post({
      hookEventName: 'Stop',
      sessionId: '019e37f4-5135-7b63-a4ab-6d13aa6bf533',
      cwd: join(root, 'workspace')
    })
    await post({ hookEventName: 'UserPromptSubmit', prompt: 'old prompt' })

    releaseDiscovery()
    await new Promise((resolve) => setTimeout(resolve, 80))

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'working', prompt: 'old prompt', agentType: 'grok' })
    ])
  })

  it('updates Grok Stop with final chat-history text after a non-blocking retry', async () => {
    const tmpDir = tempDir('quirky-grok-chat-history-retry-')
    const sessionId = '019e37f4-5135-7b63-a4ab-6d13aa6bf528'
    const cwd = join(tmpDir, 'workspace')
    const sessionDir = join(tmpDir, '.grok', 'sessions', encodeURIComponent(cwd), sessionId)
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(join(sessionDir, 'chat_history.jsonl'), '')
    vi.stubEnv('HOME', tmpDir)
    vi.stubEnv('USERPROFILE', tmpDir)
    const server = await startHookServer()
    const post = hookPoster(server, 'grok')
    const listener = vi.fn()
    server.setListener(listener)

    await post({ hookEventName: 'user_prompt_submit', prompt: 'hihi' })
    await post({ hookEventName: 'Stop', sessionId, cwd })

    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          state: 'done',
          lastAssistantMessage: undefined
        })
      })
    )

    writeFileSync(
      join(sessionDir, 'chat_history.jsonl'),
      jsonl({ type: 'assistant', content: 'Hi! How can I help you today?' })
    )
    await new Promise((resolve) => setTimeout(resolve, 120))

    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          state: 'waiting',
          mainAgent: expect.objectContaining({ state: 'done' }),
          lastAssistantMessage: 'Hi! How can I help you today?'
        })
      })
    )
  })
})
