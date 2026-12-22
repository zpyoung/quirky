import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session-resume'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import { RESET_TERMINAL_CURSOR_STYLE } from '../../../../shared/terminal-mode-reset-profiles'
import {
  connectSuitePane,
  installPaneConnectionSuite,
  queueCapturingTransport
} from './pty-connection-pane-suite-fixture'
import { createDeferred, flushAsyncTicks } from './pty-connection-test-async'
import { AGENT_TASK_COMPLETE_NOTIFICATION_MAX_WAIT_MS } from './pty-connection-test-constants'
import { connectMockPanePty } from './pty-connection-test-connect-mock-pane'
import { createManager, createPane, LEAF_1 } from './pty-connection-test-pane-fixtures'
import type * as UseNotificationDispatchModule from './use-notification-dispatch'

const suite = installPaneConnectionSuite()
const PANE_KEY = makePaneKey('tab-1', LEAF_1)

/** A hidden pane whose confirmed foreground process is its own shell, under fake timers. */
async function connectHiddenShellPane(ptyId: string, deps: Record<string, unknown> = {}) {
  vi.useFakeTimers()
  vi.mocked(window.api.pty.confirmForegroundProcess).mockResolvedValue('zsh')
  const { transport, callbacks } = queueCapturingTransport(suite, ptyId, { id: ptyId })
  const pane = createPane(1)
  await connectSuitePane(suite, { isVisibleRef: { current: false }, ...deps }, pane)
  await vi.advanceTimersByTimeAsync(20)
  await flushAsyncTicks()
  return {
    pane,
    transport,
    finishCommand: () => callbacks().onData?.('\x1b]133;D;0\x07'),
    startCommand: () => callbacks().onData?.('\x1b]133;C\x07')
  }
}

// A process-lifetime producer (OpenCode 2 `opencode run`) posts the run's Done after the
// command-finished fact; the exited-agent drop must keep it, as it keeps a late hook Done.
describe('command-finished drop and a Done that lands after it', () => {
  async function connectRunPane() {
    const shell = await connectHiddenShellPane('pty-opencode-run')
    const { createTestStore } = await import('@/store/slices/store-test-helpers')
    const realStore = createTestStore()
    suite.state.dropAgentStatus.mockImplementation((key: string) => {
      delete suite.state.agentStatusByPaneKey[key]
    })
    return {
      ...shell,
      typeKey: (data: string) => {
        for (const [listener] of shell.pane.terminal.onData.mock.calls) {
          listener(data)
        }
      },
      setEntry: (entry: Partial<AgentStatusEntry>) => {
        suite.state.agentStatusByPaneKey[PANE_KEY] = {
          state: 'done',
          prompt: '',
          agentType: 'brew',
          paneKey: PANE_KEY,
          updatedAt: 2_000,
          stateStartedAt: 2_000,
          stateHistory: [],
          ...entry
        }
      },
      setStatus: (state: 'working' | 'done') => {
        realStore.getState().setAgentStatus(PANE_KEY, { state, prompt: '', agentType: 'opencode' })
        suite.state.agentStatusByPaneKey[PANE_KEY] =
          realStore.getState().agentStatusByPaneKey[PANE_KEY]
      }
    }
  }

  async function waitOutDrop(): Promise<void> {
    await vi.advanceTimersByTimeAsync(350 + 1200 + 6000)
  }

  function expectKeptDone(): void {
    expect(suite.state.dropAgentStatus).not.toHaveBeenCalled()
    expect(suite.state.agentStatusByPaneKey[PANE_KEY]).toMatchObject({ state: 'done' })
  }

  it('keeps a Done that lands after the command-finished fact', async () => {
    const pane = await connectRunPane()
    pane.setStatus('working')

    pane.finishCommand()
    pane.setStatus('done')
    await waitOutDrop()

    expectKeptDone()
  })

  it('drops a Done that landed before the command-finished fact', async () => {
    const pane = await connectRunPane()
    pane.setStatus('working')
    pane.setStatus('done')

    pane.finishCommand()
    await waitOutDrop()

    expect(suite.state.dropAgentStatus).toHaveBeenCalledWith(PANE_KEY)
  })

  // OSC 7501: a finished program's result outlives its exit until the user comes back to it.
  describe('a program status result', () => {
    const brewDone = { programStatus: { state: 'done' as const, observedAt: 2_000 } }

    async function finishWithEntry(entry: Partial<AgentStatusEntry>) {
      const pane = await connectRunPane()
      pane.setEntry(entry)
      pane.finishCommand()
      await waitOutDrop()
      return pane
    }

    it('keeps a program Done reported before the command-finished fact', async () => {
      await finishWithEntry(brewDone)

      expectKeptDone()
    })

    it('dismisses the kept result on the next keypress in the pane', async () => {
      const pane = await finishWithEntry(brewDone)

      pane.typeKey('\x1b[I')
      expect(suite.state.dropAgentStatus).not.toHaveBeenCalled()
      pane.typeKey('l')
      expect(suite.state.dropAgentStatus).toHaveBeenCalledWith(PANE_KEY)
    })

    it('dismisses the kept result when the next command starts', async () => {
      const pane = await finishWithEntry(brewDone)

      pane.startCommand()
      expect(suite.state.dropAgentStatus).toHaveBeenCalledWith(PANE_KEY)
    })

    it('dismisses a program Done that lands after the command-finished fact on the next key', async () => {
      const pane = await finishWithEntry({
        state: 'working',
        programStatus: { state: 'working', observedAt: 1_000 }
      })
      suite.state.dropAgentStatus.mockClear()
      pane.setEntry({ ...brewDone, updatedAt: 3_000, stateStartedAt: 3_000 })

      pane.typeKey('l')
      expect(suite.state.dropAgentStatus).toHaveBeenCalledWith(PANE_KEY)
    })

    it('leaves an agent Done that lands after the command-finished fact to the agent rules', async () => {
      const pane = await connectRunPane()
      pane.setStatus('working')
      pane.finishCommand()
      pane.setStatus('done')
      await waitOutDrop()

      pane.typeKey('l')
      expectKeptDone()
    })

    it('keeps a facet-less OSC Done from a non-agent program', async () => {
      await finishWithEntry({
        observation: {
          origin: 'osc',
          authorityId: 'test',
          incarnation: 1,
          revision: 1,
          observedAt: 2_000
        }
      })

      expect(suite.state.dropAgentStatus).not.toHaveBeenCalled()
    })

    it.each([
      ['a real agent Done', { ...brewDone, agentType: 'claude' }],
      ['an interrupted program Done', { ...brewDone, sessionBoundary: true }]
    ])('still drops %s', async (_label, entry) => {
      await finishWithEntry(entry)

      expect(suite.state.dropAgentStatus).toHaveBeenCalledWith(PANE_KEY)
    })
  })
})

// A hibernation kill ends the agent before the PTY, so the pane sees its own shell for a moment.
describe('shell showing through a hibernation kill', () => {
  const ptyId = 'pty-hibernating'
  const wakeSession = { providerSession: { id: 'sess-hibernating' } }

  async function connectHibernatingPane(suppressExit: boolean) {
    const shell = await connectHiddenShellPane(ptyId, {
      consumeSuppressedPtyExit: vi.fn((id: string) => {
        const suppressed = suite.state.suppressedPtyExitIds[id] === true
        delete suite.state.suppressedPtyExitIds[id]
        return suppressed
      })
    })
    suite.state.agentLaunchConfigByPaneKey[PANE_KEY] = {
      launchConfig: { agentArgs: '', agentEnv: {} },
      identity: { agentType: 'claude' }
    }
    // Hibernation writes the wake record and suppresses the exit before it kills the PTY.
    const record: SleepingAgentSessionRecord = {
      paneKey: PANE_KEY,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'sess-hibernating' },
      prompt: '',
      state: 'done',
      capturedAt: 1,
      updatedAt: 1,
      origin: 'worktree-sleep'
    }
    suite.state.sleepingAgentSessionsByPaneKey[PANE_KEY] = record
    if (suppressExit) {
      suite.state.suppressedPtyExitIds[ptyId] = true
    }
    return {
      record,
      finishCommand: shell.finishCommand,
      rebindPty: (id: string | null) => shell.transport.getPtyId.mockReturnValue(id),
      exitPty: () => {
        const onPtyExit = suite.transportOptions[0]?.onPtyExit
        if (typeof onPtyExit === 'function') {
          onPtyExit(ptyId)
        }
      }
    }
  }

  async function finishAndConfirm(pane: { finishCommand: () => void }): Promise<void> {
    pane.finishCommand()
    await vi.advanceTimersByTimeAsync(350)
  }

  function expectWakeRecordKept(): void {
    expect(suite.state.clearSleepingAgentSession).not.toHaveBeenCalled()
    expect(suite.state.sleepingAgentSessionsByPaneKey[PANE_KEY]).toMatchObject(wakeSession)
  }

  function expectWakeRecordCleared(): void {
    expect(suite.state.clearSleepingAgentSession).toHaveBeenCalledExactlyOnceWith(PANE_KEY)
  }

  it('keeps the wake record while the kill is in flight', async () => {
    const pane = await connectHibernatingPane(true)

    await finishAndConfirm(pane)

    expect(suite.state.paneForegroundAgentByPaneKey[PANE_KEY]).toEqual({
      agent: null,
      shellForeground: true
    })
    expectWakeRecordKept()
  })

  it.each(['pty-hibernating', null])(
    'preserves the wake record when a pending confirmation settles with PTY %s',
    async (boundPtyId) => {
      const pane = await connectHibernatingPane(true)
      const foreground = createDeferred<string | null>()
      vi.mocked(window.api.pty.confirmForegroundProcess).mockReturnValue(foreground.promise)

      await finishAndConfirm(pane)
      expect(window.api.pty.confirmForegroundProcess).toHaveBeenCalledExactlyOnceWith(ptyId)
      pane.exitPty()
      pane.rebindPty(boundPtyId)
      await flushAsyncTicks()
      expect(suite.state.suppressedPtyExitIds).toEqual({})
      foreground.resolve('zsh')
      await flushAsyncTicks()

      // A detached transport rejects the stale read; a retained binding reaches shell cleanup.
      expect(suite.state.paneForegroundAgentByPaneKey[PANE_KEY]?.shellForeground).toBe(
        boundPtyId === null ? undefined : true
      )
      expectWakeRecordKept()
    }
  )

  it('clears the record once another PTY is bound in place of the hibernated one', async () => {
    const pane = await connectHibernatingPane(true)

    pane.exitPty()
    await flushAsyncTicks()
    expect(suite.state.clearSleepingAgentSession).not.toHaveBeenCalled()
    // A restart binds a new PTY without consuming the armed wake.
    pane.rebindPty('pty-restarted')
    await finishAndConfirm(pane)

    expectWakeRecordCleared()
  })

  it('still clears a record beside a PTY that is not being hibernated', async () => {
    const pane = await connectHibernatingPane(false)

    await finishAndConfirm(pane)

    expectWakeRecordCleared()
  })

  it('does not protect a replacement record with the old wake target', async () => {
    const pane = await connectHibernatingPane(true)

    pane.exitPty()
    await flushAsyncTicks()
    suite.state.sleepingAgentSessionsByPaneKey[PANE_KEY] = { ...pane.record, updatedAt: 2 }
    await finishAndConfirm(pane)

    expectWakeRecordCleared()
  })
})

describe('title-idle completion against hook status', () => {
  function seedStatus(entry: Record<string, unknown>): void {
    suite.state.agentStatusByPaneKey[PANE_KEY] = {
      updatedAt: Date.now() - 60_000,
      stateStartedAt: Date.now() - 60_000,
      paneKey: PANE_KEY,
      stateHistory: [],
      ...entry
    }
  }

  async function connectIdlePane(overrides: Record<string, unknown> = {}) {
    suite.queue()
    const pane = createPane(1)
    const deps = suite.deps(overrides)
    await connectMockPanePty(pane, createManager(1), deps)
    const idleHandler = suite.transportOptions[0]?.onAgentBecameIdle as
      | ((title: string) => void)
      | undefined
    if (!idleHandler) {
      throw new Error('Expected onAgentBecameIdle to be registered')
    }
    return { pane, deps, idleHandler }
  }

  function expectCursorStyleReset(pane: ReturnType<typeof createPane>, reset: boolean): void {
    const assertion = expect(pane.terminal.write)
    const args = [RESET_TERMINAL_CURSOR_STYLE, expect.any(Function)] as const
    if (reset) {
      assertion.toHaveBeenCalledWith(...args)
    } else {
      assertion.not.toHaveBeenCalledWith(...args)
    }
  }

  it('dispatches agent-task-complete on working→idle and raises tab/worktree unread', async () => {
    const { useNotificationDispatch } = await vi.importActual<typeof UseNotificationDispatchModule>(
      './use-notification-dispatch'
    )
    // useNotificationDispatch's body runs outside React thanks to the useCallback pass-through.
    const realDispatchNotification = useNotificationDispatch('wt-1')
    const dispatchNotification = vi.fn((event) => realDispatchNotification(event))
    suite.state.agentStatusByPaneKey[PANE_KEY] = {
      state: 'done',
      prompt: 'Fix notification payloads',
      updatedAt: Date.now(),
      stateStartedAt: Date.now(),
      // The snapshot agent must match the live title ('* Claude done'); a mismatch is stale.
      agentType: 'claude',
      paneKey: PANE_KEY,
      terminalTitle: '* Claude done',
      stateHistory: [],
      toolName: 'Edit',
      toolInput: 'src/main/ipc/notifications.ts',
      lastAssistantMessage: 'Implemented the formatter.',
      interrupted: false
    }
    suite.state.worktreesByRepo.repo2 = [
      { id: 'wt-2', repoId: 'repo2', path: '/tmp/wt-2', displayName: 'feat/other' }
    ]
    suite.state.repos.push({ id: 'repo2', connectionId: null, displayName: 'docs' })
    suite.state.activeWorktreeId = 'wt-2'
    const { idleHandler } = await connectIdlePane({ dispatchNotification })

    vi.useFakeTimers()
    idleHandler('* Claude done')

    expect(suite.state.markAgentAttentionUnread).not.toHaveBeenCalled()
    expect(dispatchNotification).not.toHaveBeenCalled()

    vi.advanceTimersByTime(AGENT_TASK_COMPLETE_NOTIFICATION_MAX_WAIT_MS)
    await flushAsyncTicks()

    expect(dispatchNotification).toHaveBeenCalledWith({
      source: 'agent-task-complete',
      terminalTitle: '* Claude done',
      ptyId: 'tab-pty',
      paneKey: PANE_KEY
    })
    expect(suite.state.markAgentAttentionUnread).toHaveBeenCalledWith({
      workspaceId: 'wt-1',
      subjectKey: PANE_KEY,
      groupId: 'tab-1',
      reason: 'agent-completion'
    })
    expect(window.api.notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'agent-task-complete',
        worktreeId: 'wt-1',
        repoLabel: 'quirky',
        worktreeLabel: 'feat/notis',
        terminalTitle: '* Claude done',
        agentType: 'claude',
        agentState: 'done',
        agentPrompt: 'Fix notification payloads',
        agentToolName: 'Edit',
        agentToolInput: 'src/main/ipc/notifications.ts',
        agentLastAssistantMessage: 'Implemented the formatter.',
        agentTurnOutcome: undefined
      })
    )
  })

  it.each([
    {
      name: 'ignores title-only idle while fresh hook status is still working',
      agentType: 'pi',
      title: '/var/folders/false-idle-title'
    },
    {
      name: 'ignores an explicit idle title while fresh hook identity is unknown',
      agentType: 'unknown',
      title: 'Claude Code done'
    },
    {
      name: 'ignores a Pi idle title while compatible OMP hook status is active',
      agentType: 'omp',
      title: 'Pi ready'
    }
  ])('$name', async ({ agentType, title }) => {
    seedStatus({ state: 'working', prompt: 'still working', agentType })
    const { pane, deps, idleHandler } = await connectIdlePane()

    idleHandler(title)

    expect(deps.dispatchNotification).not.toHaveBeenCalled()
    expect(deps.setCacheTimerStartedAt).not.toHaveBeenCalled()
    expectCursorStyleReset(pane, false)
  })

  it('allows an explicit idle title from a different agent than fresh hook status', async () => {
    vi.useFakeTimers()
    seedStatus({ state: 'working', prompt: 'previous agent state', agentType: 'pi' })
    const { pane, deps, idleHandler } = await connectIdlePane()

    idleHandler('* Claude cross-agent done')
    vi.advanceTimersByTime(AGENT_TASK_COMPLETE_NOTIFICATION_MAX_WAIT_MS)

    expect(deps.dispatchNotification).toHaveBeenCalledWith({
      source: 'agent-task-complete',
      terminalTitle: '* Claude cross-agent done',
      ptyId: 'tab-pty',
      paneKey: PANE_KEY
    })
    expectCursorStyleReset(pane, true)
  })
})
