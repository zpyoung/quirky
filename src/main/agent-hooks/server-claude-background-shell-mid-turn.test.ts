import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createIterationObserver } from '../fork-loops/iteration-observer'
import { probeAgentProcessPresence } from '../../shared/agent-process-presence-probe'
import { _internals } from './server'
import {
  disposeHookRig,
  hookPoster,
  jsonl,
  paneRow,
  startHookServer,
  tempDir
} from './server-hook-rig.test-fixture'
import { PANE } from './server.test-fixtures'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

type CapturedHook = {
  scenario: string
  t: number
  kind: string
  payload: Record<string, unknown>
}

const capture: CapturedHook[] = readFileSync(
  join(
    import.meta.dirname,
    '../../shared/__fixtures__/claude-background-shell-mid-turn-hooks.jsonl'
  ),
  'utf8'
)
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
const controllers: AbortController[] = []
const ownerProcess = JSON.stringify({ pid: 4001, platform: 'darwin', startTime: 'owner-birth' })
const nestedProcess = JSON.stringify({ pid: 4002, platform: 'darwin', startTime: 'nested-birth' })
const nestedSession = '11111111-1111-4111-8111-111111111111'
const nestedPrompt =
  '=== Transcript of a conversation between a human and Claude Code === [Human]: From the user\'s avatar. The user asked: "ShopScout: next piece is listing watches, but only inside the app, no phone alert'
const nestedMessage =
  '- Claude Code ran `codex exec` in the background to build the watches (task bk05n7drx) and checked the early build log after 45 seconds. Review, fixes, the PR and the merge had not happened yet.'

vi.mock('../../shared/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: vi.fn(async () => 'live')
}))

beforeEach(() => {
  _internals.resetCachesForTests()
  vi.mocked(probeAgentProcessPresence).mockReset().mockResolvedValue('live')
})

afterEach(() => {
  for (const controller of controllers.splice(0)) {
    controller.abort()
  }
  disposeHookRig()
  vi.useRealTimers()
})

describe('Claude 2.1.357 mid-turn shell notification ingress', () => {
  it.each(['clear', 'resume'])(
    'accepts %s into a new session in the same owning process',
    async (source) => {
      const server = await startHookServer()
      const post = hookPoster(
        server,
        'claude',
        { session_id: 'owner-session' },
        { agentProcess: ownerProcess }
      )
      await post({ hook_event_name: 'SessionStart', source: 'startup' })
      await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Build listing watches' })
      await post({ hook_event_name: 'SessionStart', source, session_id: 'replacement-session' })
      expect(paneRow(server)).toMatchObject({
        state: 'done',
        providerSession: { id: 'replacement-session' }
      })
      await post({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'replacement-session',
        prompt: 'Continue listing watches'
      })
      expect(paneRow(server)).toMatchObject({
        state: 'working',
        prompt: 'Continue listing watches'
      })
    }
  )

  it.each(['owner-session', nestedSession])(
    'accepts a new Claude process in %s after the host proves its previous owner exited',
    async (session) => {
      const server = await startHookServer()
      const post = hookPoster(
        server,
        'claude',
        { session_id: 'owner-session' },
        { agentProcess: ownerProcess }
      )
      await post({ hook_event_name: 'SessionStart', source: 'startup' })
      await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Build listing watches' })
      vi.mocked(probeAgentProcessPresence).mockResolvedValueOnce('exited')
      await post(
        { hook_event_name: 'SessionStart', source: 'startup', session_id: session },
        { agentProcess: nestedProcess }
      )
      expect(paneRow(server)).toMatchObject({ state: 'done', providerSession: { id: session } })
      await post(
        {
          hook_event_name: 'UserPromptSubmit',
          session_id: session,
          prompt: 'Continue listing watches'
        },
        { agentProcess: nestedProcess }
      )
      expect(paneRow(server)).toMatchObject({
        state: 'working',
        prompt: 'Continue listing watches',
        providerSession: { id: session }
      })
    }
  )

  it('replays an already-spooled successor after probing the old owner exited', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const userDataPath = tempDir()
    const first = await startHookServer({ env: 'production', userDataPath })
    const post = hookPoster(
      first,
      'claude',
      { session_id: 'owner-session' },
      { agentProcess: ownerProcess }
    )
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Build listing watches' })
    first.flushStatusPersistSync()
    first.stop()
    vi.setSystemTime(Date.now() + 1000)
    const spoolDir = join(userDataPath, 'agent-hooks', 'spool')
    mkdirSync(spoolDir, { recursive: true })
    writeFileSync(
      join(spoolDir, 'successor.jsonl'),
      jsonl({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'claude',
        agentProcess: nestedProcess,
        receivedAt: Date.now(),
        payload: {
          hook_event_name: 'UserPromptSubmit',
          session_id: nestedSession,
          prompt: 'Continue listing watches'
        }
      })
    )
    vi.setSystemTime(Date.now() + 2000)
    vi.mocked(probeAgentProcessPresence).mockResolvedValueOnce('exited')
    const restored = await startHookServer({ env: 'production', userDataPath })
    expect(paneRow(restored)).toMatchObject({
      state: 'working',
      prompt: 'Continue listing watches',
      providerSession: { id: nestedSession }
    })
  })

  it.each(['owner', 'sender'])(
    'keeps legacy session replacement when the %s process identity is missing',
    async (missing) => {
      const server = await startHookServer()
      const post = hookPoster(server)
      await post(
        {
          hook_event_name: 'UserPromptSubmit',
          session_id: 'owner-session',
          prompt: 'Build listing watches'
        },
        { agentProcess: missing === 'owner' ? undefined : ownerProcess }
      )
      await post(
        {
          hook_event_name: 'UserPromptSubmit',
          session_id: nestedSession,
          prompt: 'Continue listing watches'
        },
        { agentProcess: missing === 'sender' ? undefined : nestedProcess }
      )
      expect(paneRow(server)).toMatchObject({
        state: 'working',
        prompt: 'Continue listing watches',
        providerSession: { id: nestedSession }
      })
    }
  )

  it('keeps real subagent lifecycle hooks from another process and session', async () => {
    const server = await startHookServer()
    const post = hookPoster(
      server,
      'claude',
      { session_id: 'owner-session' },
      { agentProcess: ownerProcess }
    )
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Build listing watches' })
    await post({ hook_event_name: 'Stop', background_tasks: [] })
    await post(
      {
        hook_event_name: 'SubagentStart',
        session_id: nestedSession,
        agent_id: 'builder',
        agent_type: 'general-purpose'
      },
      { agentProcess: nestedProcess }
    )
    expect(paneRow(server)).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done' },
      prompt: 'Build listing watches'
    })
    await post(
      { hook_event_name: 'SubagentStop', session_id: nestedSession, agent_id: 'builder' },
      { agentProcess: nestedProcess }
    )
    expect(paneRow(server)).toMatchObject({
      state: 'done',
      mainAgent: { state: 'done' },
      prompt: 'Build listing watches'
    })
  })

  it.each([...new Set(capture.map((record) => record.scenario))])(
    '%s keeps the owner on Working when its Stop hook starts a nested Claude summariser',
    async (scenario) => {
      vi.useFakeTimers({
        shouldAdvanceTime: true,
        toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout']
      })
      const server = await startHookServer()
      const post = hookPoster(server, 'claude', {}, { agentProcess: ownerProcess })
      const records = capture.filter((record) => record.scenario === scenario)
      const finalWakeupIndex = records.findLastIndex(
        ({ payload }) =>
          payload.hook_event_name === 'UserPromptSubmit' &&
          String(payload.prompt).startsWith('<task-notification>')
      )
      expect(finalWakeupIndex).not.toBe(-1)
      const controller = new AbortController()
      controllers.push(controller)
      const observer = createIterationObserver({
        runtime: { waitForTerminal: vi.fn().mockRejectedValue(new Error('timeout')) },
        hookSource: server,
        inputAttribution: { userInputSince: () => false, userIdleFor: () => true }
      })
      let result: ReturnType<typeof observer.observeIteration> | undefined
      const settled = vi.fn()
      const startedAt = Date.now()
      let sawHeldStop = false
      let heldStopAt = 0
      let sawIdlePrompt = false
      for (const [index, record] of records.entries()) {
        await vi.advanceTimersByTimeAsync(
          Math.max(
            0,
            startedAt +
              Math.round(record.t * 1000) +
              (index >= finalWakeupIndex ? 210_000 : 0) -
              Date.now()
          )
        )
        if (sawHeldStop && index <= finalWakeupIndex) {
          expect(paneRow(server)?.state).toBe('working')
          expect(settled).not.toHaveBeenCalled()
        }
        await post(record.payload)
        if (!result && record.payload.hook_event_name === 'UserPromptSubmit') {
          result = observer.observeIteration({
            handle: 'listing-watches',
            paneKey: PANE,
            ptyId: 'listing-watches-pty',
            sentAt: Date.now() - 1,
            signal: controller.signal,
            onNeedsYou: vi.fn(),
            onResumed: vi.fn()
          })
          void result.then(settled)
        }
        if (record.payload.hook_event_name === 'Stop' && index < finalWakeupIndex) {
          sawHeldStop = true
          heldStopAt = Date.now()
          expect(paneRow(server)).toMatchObject({
            state: 'working',
            mainAgent: { state: 'done' }
          })
          const ownerRow = paneRow(server)
          for (const nestedHook of [
            { hook_event_name: 'SessionStart', source: 'startup' },
            { hook_event_name: 'UserPromptSubmit', prompt: nestedPrompt },
            {
              hook_event_name: 'Stop',
              background_tasks: [],
              session_crons: [],
              last_assistant_message: nestedMessage
            }
          ]) {
            await post(
              { ...nestedHook, session_id: nestedSession },
              { agentProcess: nestedProcess }
            )
          }
          // the summariser must not replace the owner's prompt, message, clock or main-agent record
          expect(paneRow(server)).toMatchObject({ state: 'working', mainAgent: { state: 'done' } })
          expect(paneRow(server)).toEqual(ownerRow)
          expect(settled).not.toHaveBeenCalled()
        }
        if (record.payload.notification_type === 'idle_prompt' && index < finalWakeupIndex) {
          sawIdlePrompt = true
          await vi.advanceTimersByTimeAsync(Math.max(0, heldStopAt + 210_000 - Date.now()))
          expect(paneRow(server)).toMatchObject({
            state: 'working',
            mainAgent: { state: 'done' }
          })
          expect(settled).not.toHaveBeenCalled()
        }
      }
      expect(sawHeldStop).toBe(true)
      expect(sawIdlePrompt).toBe(true)
      expect(paneRow(server)?.state).toBe('done')
      await vi.advanceTimersByTimeAsync(1000)
      expect(result).toBeDefined()
      await expect(result).resolves.toMatchObject({ kind: 'settled' })
    }
  )
})
