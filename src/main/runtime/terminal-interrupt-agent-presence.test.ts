import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtyProcessInspection } from '../providers/pty-process-inspection'
import { makePaneKey } from '../../shared/stable-pane-id'
import type { TerminalInputKind } from '../../shared/terminal-input-kind'
import { WRITE_ACCEPTED, type WriteSettlement } from '../../shared/pty-write-settlement'
import { agentHookRuntimeDeps } from '../agent-hooks/agent-hook-runtime-deps'
import {
  disposeHookRig,
  hookPoster,
  startHookServer
} from '../agent-hooks/server-hook-rig.test-fixture'
import { AgentStatusObservedPaneIdentities } from './agent-status-observed-pane-identity'
import { QuirkyRuntimeService } from './quirky-runtime'
import { makeStore } from './runtime-rpc-worktree-store-fixtures'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
vi.mock('../git/worktree', () => {
  const worktrees = [
    {
      path: '/tmp/worktree-a',
      head: 'abc',
      branch: 'tower-shortfall',
      isBare: false,
      isMainWorktree: false
    }
  ]
  return {
    listWorktrees: vi.fn().mockResolvedValue(worktrees),
    listWorktreesStrict: vi.fn().mockResolvedValue(worktrees)
  }
})

const LEAF = '11111111-1111-4111-8111-111111111111'
const REPLACEMENT_LEAF = '22222222-2222-4222-8222-222222222222'
const PANE = makePaneKey('tower-shortfall', LEAF)
const REPLACEMENT = makePaneKey('check-wrk-16', REPLACEMENT_LEAF)
const PROMPT = `From the user's avatar. The user asked: "Runewright: file two issues in my list and start both. One: after each wave, a short recap of what got through and which tower did the most damage. Two: when I`
const QUESTION =
  '**WRK-16 needs clarification.** Runewright has no tower prices or currency. Each wave limits Spire and Seal slots, and the build panel already shows usage. I marked WRK-16 in progress, linked the worktree, and documented the finding. No code changes or PR yet. **Suggested change:** Show “Remove 2 Spires and 1 Seal to fit this wave” when over budget. To see the current behavior, try placing two Spires on the first wave, which allows one. Should I implement the explicit slot shortfall?'

async function hiddenCodex() {
  const server = await startHookServer()
  const bindings = agentHookRuntimeDeps(server, new AgentStatusObservedPaneIdentities(), () => ({}))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture covers terminal creation and input.
  const runtime = new QuirkyRuntimeService(makeStore() as never, undefined, bindings)
  const write = vi.fn((ptyId: string, data: string, inputKind: TerminalInputKind) => {
    runtime.terminalRunFacts.recordInput(ptyId, inputKind, data)
    return true
  })
  const inspect = vi.fn<() => Promise<PtyProcessInspection>>(async () => ({
    foregroundProcess: 'codex',
    hasChildProcesses: true,
    childProcessEvidence: 'children'
  }))
  runtime.setPtyController({
    spawn: async () => ({ id: 'pty-tower-shortfall' }),
    write,
    kill: () => true,
    getForegroundProcess: async () => 'codex',
    inspectProcess: inspect
  })
  const terminal = await runtime.createTerminal('path:/tmp/worktree-a', {
    tabId: 'tower-shortfall',
    leafId: LEAF,
    launchAgent: 'codex',
    focus: false
  })
  const post = hookPoster(
    server,
    'codex',
    { session_id: 'old-codex' },
    {
      paneKey: PANE,
      tabId: 'tower-shortfall',
      worktreeId: 'repo-1::/tmp/worktree-a'
    }
  )
  await post({ hook_event_name: 'UserPromptSubmit', prompt: PROMPT })
  await post({ hook_event_name: 'Stop', last_assistant_message: QUESTION })
  expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
    state: 'waiting',
    lastAssistantMessage: QUESTION
  })
  // codex's hook envelope does not capture a pid, even on macOS.
  expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
  return { server, runtime, terminal, post, write, inspect }
}

afterEach(() => {
  disposeHookRig()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('host presence after interrupting a hidden Codex', () => {
  it.each(['input', 'hook', 'generation'] as const)(
    'does not adopt a newer baseline when %s arrives before write settlement',
    async (change) => {
      const { server, runtime, terminal, write, inspect, post } = await hiddenCodex()
      const pending = Promise.withResolvers<WriteSettlement>()
      const settle = vi.fn((ptyId: string, data: string, inputKind: TerminalInputKind) => {
        write(ptyId, data, inputKind)
        return pending.promise
      })
      const controller = runtime['ptyController']
      if (!controller) {
        throw new Error('Missing terminal controller')
      }
      controller.writeWithSettlement = settle
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const sending = runtime.sendTerminal(
        terminal.handle,
        { interrupt: true },
        { inputKind: 'driving', requireWriteSettlement: true }
      )
      await vi.advanceTimersByTimeAsync(0)
      expect(settle).toHaveBeenCalledOnce()
      if (change === 'input') {
        await runtime.sendTerminal(terminal.handle, { text: 'codex' }, { inputKind: 'driving' })
      } else if (change === 'hook') {
        await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Check WRK-16 changes' })
      } else {
        runtime['advancePtyLifecycleGeneration']('pty-tower-shortfall')
      }
      pending.resolve(WRITE_ACCEPTED)
      await sending
      await vi.advanceTimersByTimeAsync(11_000)
      expect(inspect).not.toHaveBeenCalled()
      expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
        state: change === 'hook' ? 'working' : 'waiting'
      })
    }
  )

  it.each(['live', 'unverifiable'] as const)(
    'defers to the identified owner when its host verdict is %s',
    async (verdict) => {
      const { server, runtime, terminal, inspect } = await hiddenCodex()
      const check = vi.fn(async () => verdict)
      Object.defineProperty(runtime, 'checkHookAgentPresenceFn', { value: check })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      await runtime.sendTerminal(terminal.handle, { interrupt: true }, { inputKind: 'driving' })
      await vi.advanceTimersByTimeAsync(11_000)
      expect(check).toHaveBeenCalledTimes(4)
      expect(inspect).not.toHaveBeenCalled()
      expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({ state: 'waiting' })
    }
  )

  it('does not inspect an SSH terminal on the local host', async () => {
    const { server, runtime, terminal, inspect } = await hiddenCodex()
    const pty = runtime['ptysById'].get('pty-tower-shortfall')
    if (!pty) {
      throw new Error('Missing terminal')
    }
    pty.connectionId = 'remote-mac'
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await runtime.sendTerminal(terminal.handle, { interrupt: true }, { inputKind: 'driving' })
    await vi.advanceTimersByTimeAsync(11_000)
    expect(inspect).not.toHaveBeenCalled()
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({ state: 'waiting' })
  })

  it.each(['input', 'hook', 'disconnect'] as const)(
    'ignores an empty-shell answer superseded by %s',
    async (change) => {
      const { server, runtime, terminal, inspect, post } = await hiddenCodex()
      const pending = Promise.withResolvers<PtyProcessInspection>()
      inspect.mockReturnValue(pending.promise)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      await runtime.sendTerminal(terminal.handle, { interrupt: true }, { inputKind: 'driving' })
      await vi.advanceTimersByTimeAsync(300)
      expect(inspect).toHaveBeenCalledOnce()
      if (change === 'input') {
        await runtime.sendTerminal(terminal.handle, { text: 'codex' }, { inputKind: 'driving' })
      } else if (change === 'hook') {
        await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Check WRK-16 changes' })
      } else {
        const pty = runtime['ptysById'].get('pty-tower-shortfall')
        if (!pty) {
          throw new Error('Missing terminal')
        }
        pty.connected = false
      }
      pending.resolve({
        foregroundProcess: 'zsh',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      })
      await vi.advanceTimersByTimeAsync(11_000)
      expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
        state: change === 'hook' ? 'working' : 'waiting'
      })
    }
  )

  it('retires the old question after shutdown without a renderer or another hook', async () => {
    const { server, runtime, terminal, write, inspect } = await hiddenCodex()
    const replacement = hookPoster(
      server,
      'codex',
      { session_id: 'replacement-codex' },
      {
        paneKey: REPLACEMENT,
        tabId: 'check-wrk-16',
        worktreeId: 'repo-1::/tmp/worktree-a'
      }
    )
    await replacement({ hook_event_name: 'UserPromptSubmit', prompt: 'Check WRK-16 changes' })
    await replacement({
      hook_event_name: 'Stop',
      last_assistant_message:
        'WRK-16 is complete and squash-merged in [PR #32](https://github.com/zpyoung/workday-runewright/pull/32). All required checks passed.'
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const send = await runtime.sendTerminal(
      terminal.handle,
      { interrupt: true },
      { inputKind: 'driving' }
    )
    expect(send.accepted).toBe(true)
    expect(write).toHaveBeenCalledWith('pty-tower-shortfall', '\x03', 'driving')

    await vi.advanceTimersByTimeAsync(300)
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({ state: 'waiting' })
    inspect.mockResolvedValue({
      foregroundProcess: '-zsh',
      hasChildProcesses: false,
      childProcessEvidence: 'no-children'
    })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
    expect(server.getStatusSnapshotForPane(PANE)).toEqual([
      expect.objectContaining({
        providerSessionOnly: true,
        providerSession: { key: 'session_id', id: 'old-codex' }
      })
    ])
    expect(server._getStateForTests().lastStatusByPaneKey.get(PANE)).toMatchObject({
      retainedForLiveness: true
    })
    expect(server.readWorkerTerminalHookBlock(PANE)).toBeNull()
    expect(server.getStatusSnapshotForPane(REPLACEMENT)[0]).toMatchObject({
      state: 'done',
      lastAssistantMessage: expect.stringContaining('PR #32')
    })
  })

  it('keeps an existing resume identity after a stray interrupt at the shell prompt', async () => {
    const { server, runtime, terminal, inspect } = await hiddenCodex()
    server.reconcileEndedProcessForPaneKeys([PANE], { preserveResumeIdentity: true })
    const remnant = server.getStatusSnapshotForPane(PANE)
    expect(remnant).toEqual([
      expect.objectContaining({
        providerSessionOnly: true,
        providerSession: { key: 'session_id', id: 'old-codex' }
      })
    ])
    inspect.mockResolvedValue({
      foregroundProcess: 'zsh',
      hasChildProcesses: false,
      childProcessEvidence: 'no-children'
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await runtime.sendTerminal(terminal.handle, { interrupt: true }, { inputKind: 'driving' })
    await vi.advanceTimersByTimeAsync(11_000)

    expect(inspect).toHaveBeenCalled()
    expect(server.getStatusSnapshotForPane(PANE)).toEqual(remnant)
    expect(server.readWorkerTerminalHookBlock(PANE)).toBeNull()
  })

  it.each<PtyProcessInspection>([
    { foregroundProcess: 'codex', hasChildProcesses: true, childProcessEvidence: 'children' },
    { foregroundProcess: 'zsh', hasChildProcesses: true, childProcessEvidence: 'children' },
    { foregroundProcess: null, hasChildProcesses: false, childProcessEvidence: 'unverifiable' },
    { foregroundProcess: 'zsh', hasChildProcesses: false },
    { foregroundProcess: null, hasChildProcesses: false, childProcessEvidence: 'no-children' }
  ])('keeps the question without proof of an empty shell: %j', async (inspection) => {
    const { server, runtime, terminal, inspect } = await hiddenCodex()
    inspect.mockResolvedValue(inspection)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await runtime.sendTerminal(terminal.handle, { interrupt: true }, { inputKind: 'driving' })
    await vi.advanceTimersByTimeAsync(11_000)
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({ state: 'waiting' })
    expect(inspect).toHaveBeenCalledTimes(4)
  })

  it('cancels the follow-up checks when another command reaches the pane', async () => {
    const { server, runtime, terminal, inspect } = await hiddenCodex()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await runtime.sendTerminal(terminal.handle, { interrupt: true }, { inputKind: 'driving' })
    await runtime.sendTerminal(terminal.handle, { text: 'codex' }, { inputKind: 'driving' })
    await vi.advanceTimersByTimeAsync(11_000)
    expect(inspect).not.toHaveBeenCalled()
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({ state: 'waiting' })
  })

  it('cancels the follow-up checks after a newer hook replaces the captured row', async () => {
    const { server, runtime, terminal, post, inspect } = await hiddenCodex()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await runtime.sendTerminal(terminal.handle, { interrupt: true }, { inputKind: 'driving' })
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Check WRK-16 changes' })
    await vi.advanceTimersByTimeAsync(11_000)
    expect(inspect).not.toHaveBeenCalled()
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({ state: 'working' })
  })
})
