// A cancel never hides live work. These stories replay hook payloads recorded from Claude Code
// 2.1.280 over a real PTY (src/shared/__fixtures__/claude-cancel-*-hooks.jsonl, sidecars beside
// them) through the server's own HTTP ingress, and stand in for the renderer at the moments the
// driver pressed the cancel key. The captures established that a cancel fires no hook at all,
// kills only the foreground tool, and that every later Stop inventory matched the process table;
// the rules below are written against those payloads, not a remembered screen.
//
// The driver cancelled with Esc. Quirky treats a bare Esc on a Claude pane as navigation (it also
// closes the /btw composer) and infers a cancel only from Ctrl+C, so each `cancel` record is
// replayed as the Ctrl+C inference the renderer would have sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS } from '../../shared/claude-owed-task-notifications'
import { _internals, type AgentHookServer } from './server'
import { PANE, RUNNING_SHELL } from './server.test-fixtures'
import {
  disposeHookRig,
  hookPoster,
  paneRow,
  pressKey,
  startHookServer,
  tempDir
} from './server-hook-rig.test-fixture'
import {
  cancelLabelled,
  hookAt,
  hookSupersedesCancel,
  loadCapture,
  type CapturedRecord
} from './claude-cancel-capture.test-fixture'
import { loadClaudeInterruptCapture } from './claude-terminal-interrupt-capture.test-fixture'
import { createTerminalTitleTracker } from '../../shared/terminal-output-side-effects'

const trackers: ReturnType<typeof createTerminalTitleTracker>[] = []

beforeEach(() => _internals.resetCachesForTests())

afterEach(() => {
  for (const tracker of trackers.splice(0)) {
    tracker.dispose()
  }
  disposeHookRig()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function row(server: AgentHookServer) {
  const entry = paneRow(server)
  if (!entry) {
    throw new Error('the pane has no row')
  }
  // pressKey echoes the row's agent type back, so only this pins which one it is
  expect(entry.agentType).toBe('claude')
  return entry
}

/** Posts the captured hooks with these indices, in order. */
async function play(server: AgentHookServer, records: CapturedRecord[], ...indices: number[]) {
  const post = hookPoster(server)
  for (const index of indices) {
    await post(hookAt(records, index).payload)
  }
}

describe('a Claude cancel with a background shell (captured)', () => {
  const records = loadCapture('claude-cancel-shell-hooks')

  it('keeps a shell the cancelled turn left running as monitoring, in both cancel shapes', async () => {
    const server = await startHookServer()
    await play(server, records, 0, 1, 2, 3, 4)
    // The Stop that started the shell lists it; the main agent is settled and the row monitors.
    expect(hookAt(records, 4).payload.background_tasks).toEqual([
      expect.objectContaining({ type: 'shell', status: 'running', command: 'sleep 600' })
    ])
    expect(row(server)).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done' }
    })

    // A foreground turn starts on top of it and is cancelled mid-tool.
    await play(server, records, 5, 6)
    expect(row(server)).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })
    expect(row(server).workingMode).toBeUndefined()

    const midTool = cancelLabelled(records, 'ESC-during-tool')
    expect(midTool.interrupted_painted).toBe(true)
    expect(midTool.hooks_before_next_typed_prompt).toEqual([])
    expect(hookSupersedesCancel(records, midTool)).toBe(false)
    expect(pressKey(server, 'ctrl-c')).toBe(true)
    // Why: the cancel is the main agent's verdict; the shell is the inventory's fact. The row shows
    // the shell, the verdict rides `mainAgent.outcome`, and `interrupted` (a done-row flag) is absent.
    expect(row(server)).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
    expect(row(server).interrupted).toBeUndefined()

    // The next typed turn ends with the same inventory, and its plain Stop carries no verdict.
    await play(server, records, 7, 8)
    expect(hookAt(records, 8).sleep_procs).toEqual([expect.stringContaining('sleep 600')])
    expect(row(server)).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done' }
    })
    expect(row(server).mainAgent).not.toHaveProperty('outcome')

    // Cancelled again while streaming a reply, with no tool running.
    await play(server, records, 9)
    expect(row(server)).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })
    const midStream = cancelLabelled(records, 'ESC-during-stream')
    expect(hookSupersedesCancel(records, midStream)).toBe(false)
    expect(pressKey(server, 'ctrl-c')).toBe(true)
    expect(row(server)).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
  })

  it('lets the shell leave only when an inventory omits it, and then settles to done', async () => {
    const server = await startHookServer()
    await play(server, records, 0, 1, 2, 3, 4, 5, 6)
    expect(pressKey(server, 'ctrl-c')).toBe(true)
    await play(server, records, 7, 8, 9)
    expect(pressKey(server, 'ctrl-c')).toBe(true)
    await play(server, records, 10, 11)
    expect(row(server)).toMatchObject({ state: 'working', workingMode: 'monitoring' })

    // The rig SIGKILLs the shell. That is not evidence yet: nothing has reported it.
    const kill = records.find((record) => record.kind === 'kill' && record.needle === 'sleep 600')
    expect(kill).toBeDefined()
    expect(row(server)).toMatchObject({ state: 'working', workingMode: 'monitoring' })

    // The CLI notices within a second and injects a task-notification turn whose Stop reports
    // an empty inventory; that Stop is what retires the shell.
    const notification = hookAt(records, 12)
    expect(notification.payload.hook_event_name).toBe('UserPromptSubmit')
    expect(String(notification.payload.prompt)).toContain('<task-notification>')
    await hookPoster(server)(notification.payload)
    expect(row(server)).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })

    const allClear = hookAt(records, 13)
    expect(allClear.payload).toMatchObject({ hook_event_name: 'Stop', background_tasks: [] })
    expect(allClear.sleep_procs).toEqual([])
    await hookPoster(server)(allClear.payload)
    expect(row(server)).toMatchObject({ state: 'done', mainAgent: { state: 'done' } })
    expect(row(server).workingMode).toBeUndefined()
    expect(row(server).interrupted).toBeUndefined()
    expect(row(server).mainAgent).not.toHaveProperty('outcome')
  })

  it('reads the last inventory until the next one, even for a cancel right after an external kill', async () => {
    const server = await startHookServer()
    await play(server, records, ...Array.from({ length: 21 }, (_, index) => index))
    // A second shell, listed by its Stop.
    expect(hookAt(records, 20).payload.background_tasks).toEqual([
      expect.objectContaining({ command: 'sleep 500', status: 'running' })
    ])
    expect(row(server)).toMatchObject({ state: 'working', workingMode: 'monitoring' })
    await play(server, records, 21)
    expect(row(server)).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })

    // The shell is killed, then the turn is cancelled. In the capture the CLI's death
    // notification landed 0.17 s after the cancel key, inside the renderer's settle window, so
    // the renderer never sent this inference; the notification turn superseded it.
    const afterKill = cancelLabelled(records, 'ESC-during-tool-after-kill')
    expect(afterKill.hooks_before_next_typed_prompt).toEqual([22, 23])
    expect(hookSupersedesCancel(records, afterKill)).toBe(true)

    // Had the inference won the race, the row would still read the last inventory: a process
    // death is not evidence until an inventory reports it, and the next Stop does so at once.
    expect(pressKey(server, 'ctrl-c')).toBe(true)
    expect(row(server)).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
    // The shell's death notification opens a real turn, so the cancel's verdict gives way to it.
    const notification = hookAt(records, 22)
    expect(String(notification.payload.prompt)).toContain('<task-notification>')
    await hookPoster(server)(notification.payload)
    expect(row(server)).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })
    expect(row(server).workingMode).toBeUndefined()
    const settled = hookAt(records, 23)
    expect(settled.payload).toMatchObject({ hook_event_name: 'Stop', background_tasks: [] })
    await hookPoster(server)(settled.payload)
    expect(row(server)).toMatchObject({ state: 'done', mainAgent: { state: 'done' } })
    expect(row(server).workingMode).toBeUndefined()
  })

  it('keeps a scheduled session check the cancelled turn left registered as monitoring', async () => {
    // No capture registered a cron (`session_crons` was `[]` on every Stop), so this story takes
    // the captured Stop and substitutes one entry; the listener reads only the list's length.
    const server = await startHookServer()
    await play(server, records, 0, 1, 2, 3)
    const stopWithCron = hookAt(records, 4)
    expect(stopWithCron.payload.session_crons).toEqual([])
    await hookPoster(server)({
      ...stopWithCron.payload,
      background_tasks: [],
      session_crons: [{ id: 'cron-1', description: 'synthetic: check the build' }]
    })
    expect(row(server)).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done' }
    })
    await play(server, records, 5, 6)
    expect(pressKey(server, 'ctrl-c')).toBe(true)
    expect(row(server)).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
    expect(server._getStateForTests().claudeActiveSessionCronPaneKeys.has(PANE)).toBe(true)
  })
})

describe('a Claude cancel with a live subagent (captured)', () => {
  const records = loadCapture('claude-cancel-subagent-hooks')

  it('keeps the subagent working while the main agent reads cancelled', async () => {
    const server = await startHookServer()
    await play(server, records, 0, 1, 2, 3, 4, 5)
    // 2.1.280 launches the Agent tool asynchronously: the main agent Stops with the child running.
    expect(hookAt(records, 3).payload.tool_response).toMatchObject({ status: 'async_launched' })
    expect(hookAt(records, 5).payload.background_tasks).toEqual([
      expect.objectContaining({ type: 'subagent', status: 'running' })
    ])
    expect(row(server)).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done' },
      subagents: [expect.objectContaining({ state: 'working' })]
    })
    expect(row(server).workingMode).toBeUndefined()

    // The main agent starts a foreground turn beside the child and is cancelled mid-tool.
    await play(server, records, 6, 7, 8)
    expect(row(server)).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })
    const cancel = cancelLabelled(records, 'ESC-during-tool-with-bg-agent')
    expect(cancel.interrupted_painted).toBe(true)
    expect(hookSupersedesCancel(records, cancel)).toBe(false)
    expect(pressKey(server, 'ctrl-c')).toBe(true)
    expect(row(server)).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done', outcome: 'cancellation' },
      subagents: [expect.objectContaining({ state: 'working' })]
    })
    expect(row(server).workingMode).toBeUndefined()

    // The child's tool activity after the cancel keeps the row working and does not resurrect
    // the main agent; the next typed turn's Stop still lists the child.
    await play(server, records, 9)
    expect(hookAt(records, 9).payload.agent_id).toBeDefined()
    expect(row(server)).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
    await play(server, records, 10, 11)
    expect(hookAt(records, 11).sleep_procs).toHaveLength(2)
    expect(row(server)).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done' },
      subagents: [expect.objectContaining({ state: 'working' })]
    })
    expect(row(server).mainAgent).not.toHaveProperty('outcome')
  })

  it('settles the drained row as a stopped turn, never a completed one', async () => {
    // Why shouldAdvanceTime: the hooks are real loopback POSTs, which need the clock to move.
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance']
    })
    const server = await startHookServer()
    await play(server, records, 0, 1, 2, 3, 4, 5, 6, 7, 8)
    expect(pressKey(server, 'ctrl-c')).toBe(true)
    await play(server, records, 9)
    expect(row(server)).toMatchObject({ state: 'working' })
    expect(row(server).turnCompletedAt).toBeUndefined()

    // Why: a completion stamp or a done without `interrupted` is what renderers announce as finished.
    for (const index of [4, 9]) {
      await hookPoster(server)({
        ...hookAt(records, index).payload,
        hook_event_name: 'SubagentStop'
      })
    }
    // Claude owes the main agent a task notification for the launched child, so the drained row
    // is held, unstamped, until it arrives or stops being waited for.
    expect(row(server)).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
    expect(row(server).turnCompletedAt).toBeUndefined()

    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS)
    expect(row(server)).toMatchObject({
      state: 'done',
      interrupted: true,
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
    expect(row(server).turnCompletedAt).toBeUndefined()
  })
})

let server: AgentHookServer

async function hook(payload: Record<string, unknown>): Promise<void> {
  await hookPoster(server, 'claude', { session_id: 'capture-session' })(payload)
}

function title(value: string, staleWorkingTitleClear = false): void {
  server.observeClaudeTerminalEvidence(PANE, {
    kind: 'title',
    title: value,
    staleWorkingTitleClear
  })
}

function escape(): void {
  server.observeClaudeTerminalEvidence(PANE, { kind: 'input', data: '\x1b' })
}

function liveRow() {
  return paneRow(server)
}

async function startTurn(prompt = 'captured task'): Promise<void> {
  await hook({ hook_event_name: 'UserPromptSubmit', prompt })
}

function trackTitles() {
  const tracker = createTerminalTitleTracker({
    onTitle: (_normalized, raw, meta) => title(raw, meta?.staleWorkingTitleClear)
  })
  trackers.push(tracker)
  return tracker
}

function feedCapture(
  tracker: ReturnType<typeof createTerminalTitleTracker>,
  events: ReturnType<typeof loadClaudeInterruptCapture>
): void {
  for (const event of events) {
    if (event.kind === 'title') {
      tracker.handleChunk(event.chunk)
    } else {
      server.observeClaudeTerminalEvidence(PANE, { kind: 'input', data: event.text })
    }
  }
}

describe('Claude native title confirms an Escape interruption', () => {
  beforeEach(async () => {
    server = await startHookServer()
  })

  it('does not settle a stale working row when /usage is dismissed at an idle prompt', async () => {
    await startTurn()
    const tracker = trackTitles()
    feedCapture(tracker, loadClaudeInterruptCapture('idle-usage-supported'))
    expect(liveRow().state).toBe('working')
  })

  it.each(['stream-usage-cancel-quirky', 'tool-cancel-supported'])(
    'replays the real %s PTY through the title parser and canonical store',
    async (capture) => {
      const events = loadClaudeInterruptCapture(capture)
      const tracker = trackTitles()
      for (const event of events) {
        if (event.kind === 'title') {
          // Split frames too: the cancellation signal must survive transport chunking.
          const middle = Math.floor(event.chunk.length / 2)
          tracker.handleChunk(event.chunk.slice(0, middle))
          tracker.handleChunk(event.chunk.slice(middle))
          if (event.title.startsWith('✳') && liveRow()?.mainAgent?.outcome === 'cancellation') {
            expect(liveRow()).toMatchObject({ state: 'done', interrupted: true })
            expect(liveRow().turnCompletedAt).toBeUndefined()
            return
          }
        } else {
          if (event.label === 'submit-prompt') {
            await startTurn()
            if (capture === 'tool-cancel-supported') {
              await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} })
            }
          }
          server.observeClaudeTerminalEvidence(PANE, { kind: 'input', data: event.text })
          if (event.label === 'cancel-turn' || event.label === 'cancel-tool') {
            expect(liveRow().state).toBe('working')
          }
          if (event.label === 'dismiss-usage') {
            expect(liveRow().state).toBe('working')
          }
        }
      }
      throw new Error('The captured cancel did not settle the canonical row')
    }
  )

  it('preserves background shell work and its later drain', async () => {
    await startTurn()
    await hook({ hook_event_name: 'Stop', background_tasks: [RUNNING_SHELL] })
    await startTurn('followup')
    title('◐ Followup')
    escape()
    title('✳ Followup')
    expect(liveRow()).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
    await startTurn('<task-notification>Background shell finished</task-notification>')
    await hook({ hook_event_name: 'Stop', background_tasks: [] })
    expect(liveRow()).toMatchObject({ state: 'done', mainAgent: { state: 'done' } })
  })

  it('does not attribute a later idle title to an Escape that left Claude busy', async () => {
    await startTurn()
    const events = loadClaudeInterruptCapture('stream-usage-cancel-quirky')
    const cancelAt = events.findIndex(
      (event) => event.kind === 'input' && event.label === 'cancel-turn'
    )
    feedCapture(trackTitles(), cancelAt === -1 ? events : events.slice(0, cancelAt))
    title('✳ 500-row markdown table')
    expect(liveRow()).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })
    expect(liveRow().mainAgent?.outcome).not.toBe('cancellation')
  })

  it.each(['new hook', 'new input', 'reset', 'missing busy title', 'synthetic idle'])(
    'rejects %s as confirmation of an old Escape',
    async (scenario) => {
      await startTurn()
      if (scenario !== 'missing busy title') {
        title('◑ Task')
      }
      escape()
      if (scenario === 'new hook') {
        await startTurn('new turn')
      }
      if (scenario === 'new input') {
        server.observeClaudeTerminalEvidence(PANE, { kind: 'input', data: 'next prompt\r' })
      }
      if (scenario === 'reset') {
        server.observeClaudeTerminalEvidence(PANE, { kind: 'reset' })
      }
      title('✳ Task', scenario === 'synthetic idle')
      expect(liveRow().state).toBe('working')
    }
  )

  // Captured on 2.1.332 with CLAUDE_CODE_DISABLE_TERMINAL_TITLE set in ~/.claude.json: the PTY
  // carried no OSC 7501 and no title, the Escape produced no hook, only the transcript record.
  it('confirms an Escape from the transcript when Claude reports no live activity', async () => {
    const dir = tempDir('claude-silent-pane-')
    const transcript = join(dir, 'session.jsonl')
    writeFileSync(transcript, '')
    await hook({
      hook_event_name: 'UserPromptSubmit',
      prompt: 'captured task',
      transcript_path: transcript
    })
    await hook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_use_id: 'toolu_silent',
      tool_input: { command: 'python3 -c "import time; time.sleep(60)"' },
      transcript_path: transcript
    })
    escape()
    expect(liveRow().state).toBe('working')
    appendFileSync(
      transcript,
      `${JSON.stringify({
        type: 'user',
        isSidechain: false,
        message: {
          role: 'user',
          content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }]
        },
        timestamp: new Date().toISOString()
      })}\n`
    )
    await vi.waitFor(
      () =>
        expect(liveRow()).toMatchObject({
          state: 'done',
          mainAgent: { state: 'done', outcome: 'cancellation' }
        }),
      { timeout: 2_000 }
    )
  })

  it('never adjudicates a relayed pane from client-observed input or title', () => {
    server.ingestRemote(
      {
        paneKey: PANE,
        source: 'claude',
        payload: { state: 'working', agentType: 'claude', prompt: 'remote' }
      },
      'ssh-host'
    )
    title('◐ Remote')
    escape()
    title('✳ Remote')
    expect(liveRow().state).toBe('working')
  })
})
