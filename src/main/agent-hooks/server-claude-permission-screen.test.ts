import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _internals, type AgentHookServer } from './server'
import { HeadlessEmulator } from '../daemon/headless-emulator'
import { PANE } from './server.test-fixtures'
import {
  disposeHookRig,
  hookPoster,
  paneRow,
  startHookServer
} from './server-hook-rig.test-fixture'
import { AgentTransitionDetector } from './agent-transition-detector'
import { PermissionSource } from '../needs-you/sources/permission'
import { sourceTestLedger } from '../needs-you/sources/source-test-ledger.test-fixture'
import {
  createTranscriptPane,
  TRANSCRIPT_PANE_PTY_ID
} from '../runtime/agent-transcript-pane-test-harness'

const COMMAND = 'rm "$S"/{day,week,narrow}.png; sleep 120'
const DIALOG = [
  'Bash command',
  COMMAND,
  'Dangerous rm operation on possibly-empty variable path',
  'Claude Code will automatically block this request in 1:32',
  'Do you want to proceed?',
  '❯ 1. Yes',
  '  2. No',
  'tab to amend · esc to cancel'
]
const RUNNING = [
  'Copying examples, rerunning checks, retaking screenshots',
  `(ctrl+b to run in background)`,
  '✻ Mustering… (5m 31s · ↓ 23.6k tokens)',
  'Tip: Use /btw to ask a side question without interrupting Claude',
  '❯',
  'bypass permissions on · 1 shell · ↓ to manage'
]

beforeEach(() => _internals.resetCachesForTests())
afterEach(() => {
  vi.useRealTimers()
  disposeHookRig()
  vi.restoreAllMocks()
})

async function waitingPane() {
  const server = await startHookServer()
  const post = hookPoster(server)
  await post({ hook_event_name: 'UserPromptSubmit', prompt: 'retake the screenshots' })
  await post({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: COMMAND },
    tool_use_id: 'tool-screenshots'
  })
  await post({
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: { command: COMMAND }
  })
  const screen = (lines: readonly string[], baseline = paneRow(server)) => {
    if (!baseline) {
      throw new Error('the pane has no permission row')
    }
    server.observeClaudeTerminalEvidence(PANE, { kind: 'screen', lines, baseline })
  }
  return { server, post, screen }
}

function permissionTerminal(server: AgentHookServer) {
  return createTranscriptPane(
    {
      paneTitle: 'Claude',
      foregroundProcess: 'claude',
      launchAgent: 'claude',
      data: '',
      size: { cols: 120, rows: 32 }
    },
    {
      getAgentStatusSnapshotForPane: (paneKey) => server.getStatusSnapshotForPane(paneKey),
      onClaudeTerminalEvidence: (paneKey, evidence) =>
        server.observeClaudeTerminalEvidence(paneKey, evidence)
    }
  )
}

describe('Claude permission screen settlement', () => {
  it('clears Needs you and the pane while the approved command is still running', async () => {
    const { server, post, screen } = await waitingPane()
    const { ledger, dispose } = sourceTestLedger(Date.now)
    const detector = new AgentTransitionDetector({
      resolveTabWorktreeId: () => 'wt-1',
      subscribeToPtyExit: () => () => {},
      now: Date.now
    })
    const source = new PermissionSource({
      ledger: () => ledger,
      readHookRow: (paneKey) => detector.latestRow(paneKey),
      workspaceOfRow: () => ({ worktreeId: 'wt-1', sshHostId: null }),
      now: Date.now
    })
    const stopSource = detector.subscribe((change) => source.observe(change))
    const stopDetector = detector.attach(server)
    try {
      expect(ledger.snapshot()[0]).toMatchObject({ title: `Run ${COMMAND}`, counted: true })
      screen(DIALOG)
      screen(RUNNING)

      expect(paneRow(server)).toMatchObject({
        state: 'working',
        toolName: 'Bash',
        toolInput: COMMAND,
        mainAgent: { state: 'working' },
        observation: { origin: 'process' }
      })
      expect(paneRow(server)?.interactivePrompt).toBeUndefined()
      expect(server.readWorkerTerminalHookBlock(PANE)).toBe('tool')
      expect(ledger.snapshot()).toEqual([])
      expect(ledger.recent(Date.now())[0]?.resolution).toMatchObject({
        by: 'you',
        surface: 'terminal',
        reason: 'answered'
      })

      await post({ hook_event_name: 'SubagentStart', agent_id: 'later-child' })
      expect(paneRow(server)?.state).toBe('working')
      expect(ledger.snapshot()).toEqual([])
    } finally {
      stopSource()
      stopDetector()
      dispose()
    }
  })

  it('does not use an on-demand display reading as evidence for settling a later running frame', async () => {
    const { server, screen } = await waitingPane()
    const baseline = paneRow(server)
    if (!baseline) {
      throw new Error('Expected the current permission row')
    }
    server.cacheClaudePermissionScreen(PANE, baseline, DIALOG)
    expect(server.readClaudePermissionScreen(PANE)).toEqual(DIALOG)
    screen(RUNNING)
    expect(paneRow(server)?.state).toBe('waiting')
  })

  it('does not infer an answer from a working frame without first seeing this dialog', async () => {
    const { server, screen } = await waitingPane()
    screen(RUNNING)
    expect(paneRow(server)?.state).toBe('waiting')
  })

  it('keeps waiting through blank repaints, idle prompts and an unanswered dialog', async () => {
    const { server, screen } = await waitingPane()
    screen(DIALOG)
    screen([])
    screen(['❯', 'bypass permissions on'])
    screen([...RUNNING, ...DIALOG])
    expect(paneRow(server)?.state).toBe('waiting')
  })

  it('does not carry confirmation across a newer permission request', async () => {
    const { server, post, screen } = await waitingPane()
    screen(DIALOG)
    await post({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'another command' },
      tool_use_id: 'tool-other'
    })
    await post({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'another command' }
    })
    screen(RUNNING)
    expect(paneRow(server)).toMatchObject({ state: 'waiting', toolInput: 'another command' })
  })

  it('does not attribute queued old frames to a newer singleton permission request', async () => {
    const { server, post, screen } = await waitingPane()
    const baseline = paneRow(server)
    await post({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: COMMAND },
      tool_use_id: 'tool-screenshots'
    })
    await post({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'new command' },
      tool_use_id: 'tool-new'
    })
    await post({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'new command' }
    })

    screen(DIALOG, baseline)
    screen(RUNNING, baseline)

    expect(server.readClaudePermissionScreen(PANE)).toBeNull()
    expect(paneRow(server)).toMatchObject({ state: 'waiting', toolInput: 'new command' })
    expect(server.readWorkerTerminalHookBlock(PANE)).toBe('prompt')
  })

  it('does not restore a type-only child permission as though it belonged to the lead', async () => {
    const { server, post, screen } = await waitingPane()
    await post({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: COMMAND },
      tool_use_id: 'tool-screenshots'
    })
    await post({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: COMMAND },
      tool_use_id: 'tool-type-only',
      agent_type: 'reviewer'
    })
    await post({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: COMMAND },
      agent_type: 'reviewer'
    })
    screen(DIALOG)
    screen(RUNNING)
    expect(paneRow(server)?.state).toBe('waiting')
    expect(server.readWorkerTerminalHookBlock(PANE)).toBe('prompt')
  })

  it('leaves child activity to its own hook evidence', async () => {
    const { server, post, screen } = await waitingPane()
    await post({ hook_event_name: 'SubagentStart', agent_id: 'parallel-child' })
    screen(DIALOG)
    screen(RUNNING)
    expect(paneRow(server)?.state).toBe('waiting')
    expect(server.readWorkerTerminalHookBlock(PANE)).toBe('prompt')
  })

  it('forgets a seen dialog when the terminal resets', async () => {
    const { server, screen } = await waitingPane()
    const observed: string[] = []
    const stop = server.subscribeClaudePermissionScreens((paneKey) => observed.push(paneKey))
    screen(DIALOG)
    expect(server.readClaudePermissionScreen(PANE)).toEqual(DIALOG)
    server.observeClaudeTerminalEvidence(PANE, { kind: 'reset' })
    expect(server.readClaudePermissionScreen(PANE)).toBeNull()
    expect(observed).toEqual([PANE, PANE])
    stop()
    screen(RUNNING)
    expect(paneRow(server)?.state).toBe('waiting')
  })

  it('fences queued terminal paints with the row from output ingestion, not the later emulator drain', async () => {
    const { server, post } = await waitingPane()
    const { runtime } = await permissionTerminal(server)
    const blocked = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const write = HeadlessEmulator.prototype.write
    vi.spyOn(HeadlessEmulator.prototype, 'write').mockImplementationOnce(async function (
      this: HeadlessEmulator,
      data,
      options
    ) {
      started.resolve()
      await blocked.promise
      await write.call(this, data, options)
    })
    try {
      runtime.onPtyData(TRANSCRIPT_PANE_PTY_ID, `\x1b[2J\x1b[H${DIALOG.join('\r\n')}\r\n`, 1)
      runtime.onPtyData(TRANSCRIPT_PANE_PTY_ID, `\x1b[2J\x1b[H${RUNNING.join('\r\n')}\r\n`, 2)
      await started.promise
      await post({
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: COMMAND },
        tool_use_id: 'tool-screenshots'
      })
      await post({
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'new command' },
        tool_use_id: 'tool-new'
      })
      await post({
        hook_event_name: 'PermissionRequest',
        tool_name: 'Bash',
        tool_input: { command: 'new command' }
      })
      vi.useFakeTimers()
      blocked.resolve()
      await vi.advanceTimersByTimeAsync(100)
      expect(paneRow(server)).toMatchObject({ state: 'waiting', toolInput: 'new command' })
    } finally {
      blocked.resolve()
      await runtime.onPtyExit(TRANSCRIPT_PANE_PTY_ID, 0)
    }
  })

  it('reads permission dismissal from the headless terminal without a renderer or final tool hook', async () => {
    const { server } = await waitingPane()
    vi.useFakeTimers()
    const { runtime } = await permissionTerminal(server)
    try {
      runtime.onPtyData(TRANSCRIPT_PANE_PTY_ID, `\x1b[2J\x1b[H${DIALOG.join('\r\n')}\r\n`, 1)
      await vi.advanceTimersByTimeAsync(100)
      expect(paneRow(server)?.state).toBe('waiting')
      runtime.onPtyData(TRANSCRIPT_PANE_PTY_ID, `\x1b[2J\x1b[H${RUNNING.join('\r\n')}\r\n`, 2)
      await vi.advanceTimersByTimeAsync(100)
      expect(paneRow(server)?.state).toBe('working')
    } finally {
      await runtime.onPtyExit(TRANSCRIPT_PANE_PTY_ID, 0)
    }
  })
})
