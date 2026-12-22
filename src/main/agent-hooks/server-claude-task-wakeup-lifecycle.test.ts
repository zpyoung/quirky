// A task notification that never arrives must not hold the pane working for the rest of the
// session: no hook fires at the end of the lease, so the server restates the row itself.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _internals } from './server'
import { createRuntimeAutomationRunTerminalObserver } from '../automations/runtime-terminal-run-observer'
import {
  createTranscriptPane,
  TRANSCRIPT_PANE_PTY_ID
} from '../runtime/agent-transcript-pane-test-harness'
import { CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS } from '../../shared/claude-owed-task-notifications'
import { PANE, RUNNING_SHELL } from './server.test-fixtures'
import {
  disposeHookRig,
  hookPoster,
  inferenceBaseline,
  paneRow,
  pressKey,
  startHookServer,
  type Post
} from './server-hook-rig.test-fixture'
vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

type CapturedHook = { scenario: string; kind: string; payload?: Record<string, unknown> }
const hooks: CapturedHook[] = readFileSync(
  join(import.meta.dirname, '../../shared/__fixtures__/claude-task-notification-hooks.jsonl'),
  'utf8'
)
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
const SESSION = '00000000-0000-4000-8000-000000000000'

// Why shouldAdvanceTime: the hooks are real loopback POSTs, which need the clock to move.
function fakeClock(...extra: ('setInterval' | 'clearInterval')[]): void {
  vi.useFakeTimers({
    shouldAdvanceTime: true,
    toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', ...extra]
  })
}

beforeEach(() => _internals.resetCachesForTests())

const observers: AbortController[] = []

afterEach(() => {
  for (const controller of observers.splice(0)) {
    controller.abort()
  }
  disposeHookRig()
  vi.useRealTimers()
})

async function host(launchToken?: string) {
  const desktop = await startHookServer()
  const post = hookPoster(desktop, 'claude', { session_id: SESSION }, { launchToken })
  return { desktop, post, row: () => paneRow(desktop) }
}

const LAUNCH_AGENT = {
  hook_event_name: 'PostToolUse',
  tool_name: 'Agent',
  tool_response: { isAsync: true, agentId: 'a1' }
}
const NOTIFICATION = {
  hook_event_name: 'UserPromptSubmit',
  prompt: '<task-notification><task-id>a1</task-id><status>completed</status>'
}
const CHILD_START = { hook_event_name: 'SubagentStart', agent_id: 'a1' }
const CHILD_STOP = { hook_event_name: 'SubagentStop', agent_id: 'a1' }
const QUIET_STOP = { hook_event_name: 'Stop', background_tasks: [] }

async function launchAndEndChild({ post }: { post: Post }): Promise<void> {
  await post(CHILD_START)
  await post(LAUNCH_AGENT)
  await post(CHILD_STOP)
}

/** Claude launches a background shell that then vanishes unannounced. */
async function loseALaunchedShell(post: Post): Promise<void> {
  await post({ hook_event_name: 'UserPromptSubmit', prompt: 'start the dev server' })
  await post({
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_response: { backgroundTaskId: RUNNING_SHELL.id }
  })
  await post({ hook_event_name: 'Stop', background_tasks: [RUNNING_SHELL] })
  await post({ hook_event_name: 'UserPromptSubmit', prompt: 'thanks' })
  await post(QUIET_STOP)
}

describe('Claude wake-up production ingress', () => {
  it.each(['Agent', 'Bash', 'Monitor'])(
    'rejects a blank %s launch without phantom debt',
    async (tool) => {
      const server = await host()
      await server.post({ hook_event_name: 'UserPromptSubmit', prompt: 'launch' })
      await server.post({
        hook_event_name: 'PostToolUse',
        tool_name: tool,
        tool_response:
          tool === 'Agent'
            ? { isAsync: true, agentId: ' \t ' }
            : tool === 'Monitor'
              ? { taskId: ' \t ' }
              : { backgroundTaskId: ' \t ' }
      })
      if (tool === 'Agent') {
        await server.post({ hook_event_name: 'SubagentStop', agent_id: ' \t ' })
      }
      await server.post(QUIET_STOP)
      expect(server.row()?.state).toBe('done')
      expect(server.row()?.claudeTaskWakeupPending).toBeUndefined()
    }
  )

  it.each(['Agent', 'Bash', 'Monitor'])(
    'matches a padded %s launch to its canonical wake-up',
    async (tool) => {
      const server = await host()
      await server.post({ hook_event_name: 'UserPromptSubmit', prompt: 'launch' })
      await server.post({
        hook_event_name: 'PostToolUse',
        tool_name: tool,
        tool_response:
          tool === 'Agent'
            ? { isAsync: true, agentId: ' a1 ' }
            : tool === 'Monitor'
              ? { taskId: ' a1 ' }
              : { backgroundTaskId: ' a1 ' }
      })
      await server.post({
        hook_event_name: 'Stop',
        background_tasks: [
          { id: 'a1', type: tool === 'Agent' ? 'subagent' : 'shell', status: 'running' }
        ]
      })
      expect(server.row()?.claudeTaskWakeupPending).toBeUndefined()
      await server.post(tool === 'Agent' ? CHILD_STOP : QUIET_STOP)
      expect(server.row()?.claudeTaskWakeupPending).toBe('notification')
      await server.post(NOTIFICATION)
      expect(server.row()?.claudeTaskWakeupPending).toBe('finishing-turn')
      await server.post(QUIET_STOP)
      expect(server.row()?.state).toBe('done')
    }
  )

  it.each([
    'one-subagent',
    'two-subagents-together',
    'subagent-resumed',
    'subagent-with-own-shell',
    'two-shells-together'
  ])('%s never exposes completion before the final captured wake-up', async (scenario) => {
    const server = await host()
    const records = hooks.filter((record) => record.scenario === scenario && record.payload)
    const finalWakeup = records.findLastIndex(
      (record) =>
        record.payload?.hook_event_name === 'UserPromptSubmit' &&
        String(record.payload.prompt).startsWith('<task-notification>')
    )
    expect(finalWakeup).toBeGreaterThan(0)
    const prematureCompletion: number[] = []
    for (const [index, record] of records.entries()) {
      await server.post(record.payload!)
      const row = server.row()
      if (index < finalWakeup && row?.state === 'done' && !row.sessionBoundary) {
        prematureCompletion.push(index)
      }
    }
    // Every status subscriber must avoid a false whole-pane completion.
    expect(prematureCompletion).toEqual([])
    expect(server.row()).toMatchObject({ state: 'done', connectionId: null })
  })

  it('does not reopen notification debt for a duplicate child-end post', async () => {
    const server = await host()
    await server.post({ hook_event_name: 'UserPromptSubmit', prompt: 'delegate' })
    await launchAndEndChild(server)
    await server.post(NOTIFICATION)
    await server.post(QUIET_STOP)
    expect(server.row()?.state).toBe('done')
    await server.post(CHILD_STOP)
    expect(server.row()?.state).toBe('done')
    await server.post(NOTIFICATION)
    expect(server.row()?.claudeTaskWakeupPending).toBeUndefined()
  })

  it('accepts a delayed wake-up and waits for its main-agent finishing turn', async () => {
    fakeClock()
    const server = await host()
    await server.post({ hook_event_name: 'UserPromptSubmit', prompt: 'delegate then finish' })
    await server.post(CHILD_START)
    await server.post(LAUNCH_AGENT)
    await server.post({
      hook_event_name: 'Stop',
      background_tasks: [{ id: 'a1', type: 'subagent', status: 'running' }]
    })
    await server.post(CHILD_STOP)
    vi.advanceTimersByTime(5_000)
    expect(server.row()?.state).toBe('working')
    await server.post(NOTIFICATION)
    vi.advanceTimersByTime(120_000)
    expect(server.row()).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })
    await server.post(QUIET_STOP)
    expect(server.row()?.state).toBe('done')
  })
})

describe('Claude cancellation with an owed wake-up', () => {
  it.each([false, true])(
    'keeps cancellation bounded unless a new prompt opens a turn: %s',
    async (newTurn) => {
      fakeClock()
      const server = await host()
      await server.post({ hook_event_name: 'UserPromptSubmit', prompt: 'delegate' })
      await launchAndEndChild(server)
      expect(server.row()?.agentType).toBe('claude')
      expect(pressKey(server.desktop, 'ctrl-c')).toBe(true)
      expect(server.row()).toMatchObject({
        mainAgent: { state: 'done', outcome: 'cancellation' }
      })
      await server.post({
        hook_event_name: 'PostToolUse',
        tool_name: 'Read',
        tool_response: { content: 'late result' }
      })
      if (newTurn) {
        await server.post({ hook_event_name: 'UserPromptSubmit', prompt: 'start a fresh turn' })
      }
      vi.advanceTimersByTime(120_000)
      if (newTurn) {
        expect(server.row()).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })
        expect(server.row()?.mainAgent).not.toHaveProperty('outcome')
        await server.post(QUIET_STOP)
        vi.advanceTimersByTime(60_000)
        expect(server.row()?.state).toBe('done')
      } else {
        expect(server.row()).toMatchObject({
          state: 'done',
          interrupted: true,
          mainAgent: { state: 'done', outcome: 'cancellation' }
        })
      }
    }
  )
})

describe('real automation Claude wake-up oracle', () => {
  it.each([
    'stop',
    'missing-notification',
    'native-idle',
    'cancel',
    'duplicate',
    'shell-duplicate',
    'end-before-launch',
    'notification-before-launch',
    'notification-before-end'
  ])(
    'waits on captured ready bytes through task finishing or missing wake-up expiry: %s',
    async (ending) => {
      const server = await host('transcript-launch')
      const controller = new AbortController()
      observers.push(controller)
      const ready = readFileSync(
        join(import.meta.dirname, '../runtime/__fixtures__/claude-ready-task-wakeup.txt'),
        'utf8'
      )
      const pane = await createTranscriptPane(
        {
          paneTitle: 'Terminal',
          foregroundProcess: 'claude',
          data: '',
          launchAgent: 'claude'
        },
        { getAgentStatusSnapshot: () => server.desktop.getStatusSnapshot() }
      )
      const observer = createRuntimeAutomationRunTerminalObserver(pane.runtime)
      const settled = vi.fn()
      fakeClock('setInterval', 'clearInterval')
      await server.post({ hook_event_name: 'UserPromptSubmit', prompt: 'delegate then finish' })
      const earlyDelivery = ending.startsWith('notification-before-')
      const watch = () => {
        const watching = observer.observeCompletion(pane.handle, { signal: controller.signal })
        void watching.then(settled, () => {})
      }
      if (!earlyDelivery) {
        watch()
        await vi.advanceTimersByTimeAsync(300)
      } else {
        pane.runtime.onPtyData(TRANSCRIPT_PANE_PTY_ID, ready, Date.now())
        await vi.advanceTimersByTimeAsync(1)
      }
      const shell = ending === 'shell-duplicate'
      const reordered = [
        'end-before-launch',
        'notification-before-launch',
        'notification-before-end'
      ].includes(ending)
      if (!shell) {
        await server.post(CHILD_START)
      }
      if (ending === 'notification-before-end') {
        await server.post(NOTIFICATION)
      }
      if (reordered) {
        await server.post(CHILD_STOP)
      }
      if (ending === 'notification-before-launch') {
        await server.post(NOTIFICATION)
      }
      await server.post({
        hook_event_name: 'PostToolUse',
        tool_name: shell ? 'Bash' : 'Agent',
        tool_response: shell ? { backgroundTaskId: 'a1' } : { isAsync: true, agentId: 'a1' }
      })
      if (ending !== 'cancel' && !ending.startsWith('notification-before-')) {
        await server.post({
          hook_event_name: 'Stop',
          background_tasks: reordered
            ? []
            : [{ id: 'a1', type: shell ? 'shell' : 'subagent', status: 'running' }]
        })
      }
      if (!reordered) {
        await server.post(shell ? QUIET_STOP : CHILD_STOP)
      }
      if (ending === 'cancel') {
        expect(server.row()?.agentType).toBe('claude')
        expect(pressKey(server.desktop, 'ctrl-c')).toBe(true)
      }
      expect(server.row()?.mainAgent?.state).toBe(
        ending.startsWith('notification-before-') ? 'working' : 'done'
      )
      if (earlyDelivery) {
        watch()
      } else {
        pane.runtime.onPtyData(TRANSCRIPT_PANE_PTY_ID, ready, Date.now())
      }
      await vi.advanceTimersByTimeAsync(100)
      expect(settled).not.toHaveBeenCalled()
      if (ending === 'missing-notification' || ending === 'cancel') {
        await vi.advanceTimersByTimeAsync(59_000)
        expect(settled).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(4_200)
        expect(server.row()?.state).toBe('done')
      } else {
        await server.post(NOTIFICATION)
        await server.post(NOTIFICATION)
        await vi.advanceTimersByTimeAsync(120_000)
        expect(settled).not.toHaveBeenCalled()
        expect(server.row()?.claudeTaskWakeupPending).toBe('finishing-turn')
        if (ending === 'native-idle') {
          pane.runtime.onPtyData(TRANSCRIPT_PANE_PTY_ID, ready, Date.now())
        } else {
          await server.post(QUIET_STOP)
          if (ending === 'duplicate' || ending === 'shell-duplicate') {
            await server.post(NOTIFICATION)
            expect(server.row()?.claudeTaskWakeupPending).toBeUndefined()
          }
        }
        await vi.advanceTimersByTimeAsync(2_100)
      }
      expect(settled).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }))
      if (ending === 'missing-notification') {
        await server.post(NOTIFICATION)
        expect(server.row()?.claudeTaskWakeupPending).toBe('finishing-turn')
        await server.post(QUIET_STOP)
        expect(server.row()?.claudeTaskWakeupPending).toBeUndefined()
      }
    }
  )
})

describe('Claude finishing turn permission restoration', () => {
  it.each(['lead', 'child'])(
    'retains the cycle through a %s question and clears it on Stop or a fresh prompt',
    async (owner) => {
      const server = await host()
      await server.post({ hook_event_name: 'UserPromptSubmit', prompt: 'delegate' })
      await launchAndEndChild(server)
      await server.post(NOTIFICATION)
      expect(server.row()?.claudeTaskWakeupPending).toBe('finishing-turn')
      const child = owner === 'child' ? { agent_id: 'child-question' } : {}
      await server.post({
        hook_event_name: 'PreToolUse',
        tool_name: 'AskUserQuestion',
        tool_use_id: 'question',
        ...child
      })
      expect(server.row()).toMatchObject({
        state: 'waiting',
        claudeTaskWakeupPending: 'finishing-turn'
      })
      expect(server.row()?.agentType).toBe('claude')
      expect(server.desktop.inferQuestionAnswered(inferenceBaseline(server.desktop))).toBe(true)
      await server.post({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_response: {} })
      expect(server.row()).toMatchObject({
        mainAgent: { state: 'working' },
        claudeTaskWakeupPending: 'finishing-turn'
      })
      if (owner === 'lead') {
        await server.post({ hook_event_name: 'UserPromptSubmit', prompt: 'a fresh typed turn' })
        expect(server.row()?.claudeTaskWakeupPending).toBeUndefined()
      }
      await server.post(QUIET_STOP)
      expect(server.row()?.claudeTaskWakeupPending).toBeUndefined()
    }
  )

  it('pairs a sticky child permission with the current lead cycle instead of retaining a stale phase', async () => {
    const server = await host()
    await server.post({ hook_event_name: 'UserPromptSubmit', prompt: 'delegate' })
    await launchAndEndChild(server)
    await server.post(NOTIFICATION)
    await server.post({
      hook_event_name: 'PermissionRequest',
      agent_id: 'b1',
      tool_name: 'Bash',
      tool_use_id: 'child-tool'
    })
    await server.post({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_response: {} })
    expect(server.row()).toMatchObject({
      state: 'waiting',
      claudeTaskWakeupPending: 'finishing-turn',
      mainAgent: { state: 'working' }
    })
    await server.post({
      hook_event_name: 'Stop',
      background_tasks: [{ id: 'b1', type: 'subagent', status: 'running' }]
    })
    expect(server.row()).toMatchObject({ state: 'waiting', mainAgent: { state: 'done' } })
    expect(server.row()?.claudeTaskWakeupPending).toBeUndefined()
  })
})

describe('Claude owed task notification expiry on the hook server', () => {
  it('settles a pane whose launched shell vanished without a notification', async () => {
    fakeClock()
    const server = await startHookServer()
    const states: string[] = []
    server.setListener((event) => states.push(event.payload.state))
    const post = hookPoster(server, 'claude', { session_id: 'session-1' })
    await loseALaunchedShell(post)
    expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('working')

    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS)

    expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('done')
    expect(states.at(-1)).toBe('done')
  })
})

describe('Claude owed task notification after a SessionEnd', () => {
  const OWNER = 4242

  /** A pane whose owning Claude launched a background shell that then vanished unannounced. */
  async function heldByAnOwedShell() {
    const server = await startHookServer()
    const agentProcess = (pid: number) =>
      JSON.stringify({ pid, platform: 'darwin', startTime: 'Fri Oct  2 12:00:00 2026' })
    const post = hookPoster(
      server,
      'claude',
      { session_id: 'session-1' },
      { agentProcess: agentProcess(OWNER) }
    )
    await loseALaunchedShell(post)
    const exit = (pid: number) =>
      post(
        { hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' },
        { agentProcess: agentProcess(pid) }
      )
    const row = () => {
      const entry = paneRow(server)
      if (!entry) {
        throw new Error('the pane has no row')
      }
      return entry
    }
    return { exit, row }
  }

  it('drops what was owed when the owning Claude process exits', async () => {
    fakeClock()
    const server = await heldByAnOwedShell()
    await server.exit(OWNER)
    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS)

    // Only resume identity is left; nothing restates the exited agent as live.
    expect(server.row()).toMatchObject({ providerSessionOnly: true })
  })

  it('keeps what is owed when a nested Claude in the same pane exits', async () => {
    fakeClock()
    const server = await heldByAnOwedShell()
    // The nested process is not the pane's owner, so its exit is refused.
    await server.exit(5151)
    expect(server.row()).toMatchObject({ state: 'working' })
    expect(server.row().providerSessionOnly).toBeUndefined()

    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS)
    expect(server.row()).toMatchObject({ state: 'done' })
  })
})
