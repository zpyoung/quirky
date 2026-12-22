import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setPresenceGated } from '@/hooks/agent-auto-ack-presence'
import {
  dispatchTerminalNotification,
  type TerminalNotificationEvent
} from './use-notification-dispatch'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status-types'
import { buildAgentNotificationId } from '../../../../shared/agent-notification-id'
import { makeTabGroup, makeUnifiedTab } from '../../store/slices/store-session-test-harness'
import {
  LIVE_LEAF_ID,
  PANE_KEY,
  STALE_LEAF_ID,
  STALE_PANE_KEY,
  getLastNotificationDispatchArg,
  makeAgentStatus,
  playDesktopNotificationSound,
  resetNotificationDispatchMockState,
  stubDocumentFocus,
  type NotificationDispatchMockState
} from './notification-dispatch-test-harness'

// The user is present unless a test says otherwise.
beforeEach(() => setPresenceGated(false))
afterEach(() => setPresenceGated(true))

vi.mock('@/store', async () => {
  const harness = await import('./notification-dispatch-test-harness')
  return harness.createNotificationDispatchStoreModuleMock()
})

vi.mock('@/lib/desktop-notification-sound', async () => {
  const harness = await import('./notification-dispatch-test-harness')
  return harness.createDesktopNotificationSoundModuleMock()
})

let mockState: NotificationDispatchMockState

/** Hides wt-primary with "Hide CLI-created" and hydrates the inputs the mute check reads. */
function hideCliCreatedPrimary(notifyHiddenWorkspaces: boolean): void {
  const [primary, secondary] = mockState.worktreesByRepo.repo1
  Object.assign(mockState, {
    persistedUIReady: true,
    workspaceSessionReady: true,
    showSleepingWorkspaces: true,
    hideCliCreatedWorkspaces: true,
    hideDefaultBranchWorkspace: false,
    hideAutomationGeneratedWorkspaces: false,
    hideDetachedHeadWorkspaces: false,
    hideWorkspacesFromOtherDevices: false,
    filterRepoIds: [],
    worktreeLineageById: {},
    folderWorkspaces: [],
    worktreesByRepo: {
      repo1: [
        { ...primary, isArchived: false, cliProvenance: { kind: 'created-by-cli', createdAt: 0 } },
        { ...secondary, isArchived: false }
      ]
    }
  })
  mockState.settings.notifications = { ...mockState.settings.notifications, notifyHiddenWorkspaces }
}

function complete(
  overrides: Partial<TerminalNotificationEvent> = {},
  worktreeId = 'wt-primary'
): void {
  dispatchTerminalNotification(worktreeId, {
    source: 'agent-task-complete',
    terminalTitle: 'codex',
    paneKey: PANE_KEY,
    ...overrides
  })
}

function expectDispatched(fields: Record<string, unknown>): void {
  expect(window.api.notifications.dispatch).toHaveBeenCalledWith(expect.objectContaining(fields))
}

function expectUnread(subjectKey: string = PANE_KEY, groupId = 'tab-1'): void {
  expect(mockState.markAgentAttentionUnread).toHaveBeenCalledWith({
    workspaceId: 'wt-primary',
    subjectKey,
    groupId,
    reason: 'agent-completion'
  })
}

function expectNothingDelivered(): void {
  expect(window.api.notifications.dispatch).not.toHaveBeenCalled()
  expect(mockState.markAgentAttentionUnread).not.toHaveBeenCalled()
}

const bell = { source: 'terminal-bell' as const, terminalTitle: 'codex' }

describe('dispatchTerminalNotification', () => {
  const liveLeafId = LIVE_LEAF_ID
  const staleLeafId = STALE_LEAF_ID
  const paneKey = PANE_KEY
  const stalePaneKey = STALE_PANE_KEY

  beforeEach(() => {
    mockState = resetNotificationDispatchMockState()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function setStatus(overrides: Parameters<typeof makeAgentStatus>[1] = {}): void {
    mockState.agentStatusByPaneKey[paneKey] = makeAgentStatus(paneKey, overrides)
  }

  /** A `working` row last touched `ageMs` ago, with no assistant message yet. */
  function setWorking(overrides: Parameters<typeof makeAgentStatus>[1] = {}, ageMs = 60_000): void {
    setStatus({
      state: 'working',
      updatedAt: Date.now() - ageMs,
      stateStartedAt: Date.now() - ageMs,
      lastAssistantMessage: undefined,
      ...overrides
    })
  }

  const claudeRow = (stateStartedAt: number) =>
    setStatus({ state: 'working', stateStartedAt, agentType: 'claude', terminalTitle: 'claude' })

  const claudeDone = (stateStartedAt: number, prompt = 'review the PR') => ({
    state: 'done' as const,
    prompt,
    agentType: 'claude' as const,
    stateStartedAt
  })

  const codexDone = {
    state: 'done' as const,
    prompt: 'codex-hook-notify',
    agentType: 'codex' as const,
    lastAssistantMessage: 'Done.'
  }

  const codexDoneFields = {
    agentType: 'codex',
    agentState: 'done',
    agentPrompt: 'codex-hook-notify',
    agentLastAssistantMessage: 'Done.'
  }

  const idFor = (stateStartedAt: number) =>
    buildAgentNotificationId({ worktreeId: 'wt-primary', paneKey, stateStartedAt })

  it('uses a live pane key when marking inactive worktree attention', () => {
    complete()

    expectDispatched({
      source: 'agent-task-complete',
      notificationId: idFor(mockState.agentStatusByPaneKey[paneKey].stateStartedAt),
      worktreeId: 'wt-primary',
      paneKey,
      repoLabel: 'quirky',
      worktreeLabel: 'master',
      terminalTitle: 'codex',
      isActiveWorktree: false,
      ...codexDoneFields
    })
    expectUnread()
  })

  it('builds the notification id from a completion snapshot, not the pinned working row', () => {
    // Why: the stored row must name the event's agent, or it is dropped for identity mismatch
    // and the assertion would hold whichever side of the `??` wins.
    claudeRow(Date.now() - 60_000)
    const turnCompletedAt = Date.now()

    complete({ terminalTitle: 'claude', agentStatusSnapshot: claudeDone(turnCompletedAt) })

    expectDispatched({ notificationId: idFor(turnCompletedAt) })
  })

  it.each([
    { clientStateStartedAt: 5_000, hostTurnCompletedAt: 2_000 },
    { clientStateStartedAt: 2_000, hostTurnCompletedAt: 5_000 }
  ])(
    'accepts a host-stamped completion across client/host clock skew %#',
    ({ clientStateStartedAt, hostTurnCompletedAt }) => {
      claudeRow(clientStateStartedAt)

      complete({
        terminalTitle: 'claude',
        agentStatusSnapshot: {
          ...claudeDone(hostTurnCompletedAt),
          localStateStartedAt: clientStateStartedAt,
          turnCompletedAt: hostTurnCompletedAt
        }
      })

      expectDispatched({ source: 'agent-task-complete' })
    }
  )

  it.each([
    ['--dangerously-skip-permissions', 'ask_permission', false],
    ['', 'ask_permission', true],
    ['--dangerously-skip-permissions', 'ask_question', true],
    ['-- --dangerously-skip-permissions', 'ask_permission', true]
  ])(
    'banners Antigravity waits only when a person must answer (args %j, tool %s)',
    (agentArgs, toolName, banners) => {
      mockState.agentLaunchConfigByPaneKey[paneKey] = {
        launchConfig: { agentArgs },
        identity: { agentType: 'antigravity' }
      }
      const waiting = {
        state: 'waiting' as const,
        prompt: 'p',
        agentType: 'antigravity' as const,
        toolName,
        stateStartedAt: 1_000
      }
      setStatus(waiting)

      complete({ terminalTitle: 'agy', agentStatusSnapshot: waiting })

      expect(vi.mocked(window.api.notifications.dispatch).mock.calls.length > 0).toBe(banners)
    }
  )

  it.each([
    {
      title: 'uses a live pane key when inactive worktree tab membership is not hydrated',
      arrange: () => {
        mockState.tabsByWorktree = {}
      }
    },
    {
      title: 'uses tab liveness when the layout has the leaf but no leaf pty binding yet',
      arrange: () => {
        mockState.terminalLayoutsByTabId['tab-1'].ptyIdsByLeafId = {}
      }
    },
    {
      title: 'hands the completion to the attention module whatever the pane-attention setting',
      arrange: () => {
        mockState.settings.experimentalTerminalAttention = false
      }
    },
    {
      title: 'offers attention-only completion to main for independent mobile delivery',
      arrange: () => {
        mockState.settings.notifications = { ...mockState.settings.notifications, enabled: false }
      }
    },
    // Why: the renderer never reads the desktop banner gate — main applies it after unread
    // and mobile delivery, so a disabled banner must still leave unread + tray attention.
    {
      title:
        'writes unread with the completion reason while the agent-complete banner toggle is off',
      arrange: () => {
        mockState.settings.notifications = {
          ...mockState.settings.notifications,
          enabled: true,
          agentTaskComplete: false
        }
      }
    },
    {
      title: 'marks the selected worktree unread when Quirky is backgrounded',
      arrange: () => {
        mockState.settings.experimentalTerminalAttention = false
        mockState.activeWorktreeId = 'wt-primary'
        stubDocumentFocus({ visibilityState: 'hidden', focused: false })
      }
    }
  ])('$title', ({ arrange }) => {
    arrange()

    complete()

    expectDispatched({ source: 'agent-task-complete', worktreeId: 'wt-primary', paneKey })
    expectUnread()
  })

  it('names the server running the workspace so a phone opens it there, and none for local work', () => {
    for (const workspaceOwner of [
      { executionHostId: 'local' as const, runtimeEnvironmentId: null },
      // A server's own SSH target still runs behind that server.
      { executionHostId: 'ssh:qa' as const, runtimeEnvironmentId: 'env-1' },
      // A tab stamped with the server before its environment is known.
      { executionHostId: 'runtime:env-2' as const, runtimeEnvironmentId: null }
    ]) {
      complete({ workspaceOwner })
    }
    const calls = vi.mocked(window.api.notifications.dispatch).mock.calls
    expect(calls.map(([request]) => request.executionHost)).toEqual([
      undefined,
      'runtime:env-1',
      'runtime:env-2'
    ])
  })

  it('records a bell as a distinct reason and never as an agent completion', () => {
    dispatchTerminalNotification('wt-primary', { source: 'terminal-bell', paneKey })

    expect(mockState.markAgentAttentionUnread).not.toHaveBeenCalled()
    expectDispatched({ source: 'terminal-bell', paneKey })
  })

  it('does not mark the visible focused pane unread', () => {
    mockState.activeWorktreeId = 'wt-primary'
    mockState.activeGroupIdByWorktree['wt-primary'] = 'group-1'
    mockState.groupsByWorktree['wt-primary'] = [
      makeTabGroup({
        id: 'group-1',
        worktreeId: 'wt-primary',
        activeTabId: 'tab-1',
        tabOrder: ['tab-1']
      })
    ]
    mockState.unifiedTabsByWorktree['wt-primary'] = [
      makeUnifiedTab({ id: 'tab-1', worktreeId: 'wt-primary', groupId: 'group-1' })
    ]
    stubDocumentFocus({ visibilityState: 'visible', focused: true })

    complete()

    expect(window.api.notifications.dispatch).toHaveBeenCalled()
    expect(mockState.markAgentAttentionUnread).not.toHaveBeenCalled()
  })

  it('marks a hidden tab in the focused worktree unread', () => {
    const hiddenLeafId = '33333333-3333-4333-8333-333333333333'
    const hiddenPaneKey = `tab-2:${hiddenLeafId}`
    mockState.activeWorktreeId = 'wt-primary'
    mockState.activeTabId = 'tab-1'
    mockState.tabsByWorktree['wt-primary'].push({ id: 'tab-2', ptyId: 'pty-2' })
    mockState.ptyIdsByTabId['tab-2'] = ['pty-2']
    mockState.terminalLayoutsByTabId['tab-2'] = {
      root: { type: 'leaf', leafId: hiddenLeafId },
      activeLeafId: hiddenLeafId,
      expandedLeafId: null,
      ptyIdsByLeafId: { [hiddenLeafId]: 'pty-2' }
    }
    mockState.agentStatusByPaneKey[hiddenPaneKey] = makeAgentStatus(hiddenPaneKey)
    stubDocumentFocus({ visibilityState: 'visible', focused: true })

    complete({ paneKey: hiddenPaneKey })

    expect(window.api.notifications.dispatch).toHaveBeenCalled()
    expectUnread(hiddenPaneKey, 'tab-2')
  })

  it('marks a hidden split pane in the focused tab unread', () => {
    mockState.activeWorktreeId = 'wt-primary'
    mockState.activeTabId = 'tab-1'
    mockState.ptyIdsByTabId['tab-1'] = ['pty-1', 'pty-2']
    mockState.terminalLayoutsByTabId['tab-1'] = {
      root: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', leafId: liveLeafId },
        second: { type: 'leaf', leafId: staleLeafId }
      },
      activeLeafId: liveLeafId,
      expandedLeafId: null,
      ptyIdsByLeafId: { [liveLeafId]: 'pty-1', [staleLeafId]: 'pty-2' }
    }
    mockState.agentStatusByPaneKey[stalePaneKey] = makeAgentStatus(stalePaneKey)
    stubDocumentFocus({ visibilityState: 'visible', focused: true })

    complete({ paneKey: stalePaneKey })

    expect(window.api.notifications.dispatch).toHaveBeenCalled()
    expectUnread(stalePaneKey)
  })

  it('uses a fresh hook snapshot when inactive PTY liveness has not caught up', () => {
    mockState.ptyIdsByTabId = {}

    complete()

    expectDispatched({
      source: 'agent-task-complete',
      worktreeId: 'wt-primary',
      paneKey,
      ...codexDoneFields
    })
    expectUnread()
  })

  it('uses accepted hook snapshot timing for the notification id when the live store row is gone before dispatch', () => {
    mockState.ptyIdsByTabId = {}
    mockState.agentStatusByPaneKey = {}
    const stateStartedAt = Date.now() - 1_000

    complete({ agentStatusSnapshot: { ...codexDone, stateStartedAt } })

    expectDispatched({
      source: 'agent-task-complete',
      notificationId: idFor(stateStartedAt),
      worktreeId: 'wt-primary',
      paneKey,
      ...codexDoneFields
    })
    expectUnread()
  })

  it.each([
    {
      title: 'does not let fresh active status suppress a completion from another named agent',
      terminalTitle: '✳ Claude Code',
      arrange: () =>
        setStatus({
          state: 'working',
          agentType: 'codex',
          terminalTitle: 'Codex',
          lastAssistantMessage: undefined
        }),
      snapshot: undefined,
      absent: ['agentType', 'agentLastAssistantMessage'] as const
    },
    {
      title: 'does not reuse an event snapshot when the terminal title names another agent',
      terminalTitle: '✳ Claude Code',
      arrange: () => {
        mockState.agentStatusByPaneKey = {}
      },
      snapshot: { ...codexDone, prompt: 'codex prompt', lastAssistantMessage: 'Codex done.' },
      absent: ['notificationId', 'agentType', 'agentPrompt', 'agentLastAssistantMessage'] as const
    },
    {
      title:
        'does not reuse an untyped fresh agent snapshot when the terminal title names an agent',
      terminalTitle: 'Claude Code',
      arrange: () =>
        setStatus({
          agentType: undefined,
          terminalTitle: 'unknown',
          lastAssistantMessage: 'Previous agent done.'
        }),
      snapshot: undefined,
      absent: ['agentType', 'agentLastAssistantMessage'] as const
    }
  ])('$title', ({ terminalTitle, arrange, snapshot, absent }) => {
    arrange()

    complete({
      terminalTitle,
      ...(snapshot ? { agentStatusSnapshot: { ...snapshot, stateStartedAt: Date.now() } } : {})
    })

    const dispatchArgs = getLastNotificationDispatchArg()
    expect(dispatchArgs).toEqual(
      expect.objectContaining({
        source: 'agent-task-complete',
        worktreeId: 'wt-primary',
        paneKey,
        terminalTitle
      })
    )
    for (const field of absent) {
      expect(dispatchArgs?.[field]).toBeUndefined()
    }
  })

  it('keeps a fresh agent snapshot when the terminal title matches the stored agent', () => {
    setStatus({ agentType: 'codex', terminalTitle: 'Codex', lastAssistantMessage: 'Codex done.' })

    complete({ terminalTitle: '⠋ Codex' })

    expectDispatched({ agentType: 'codex', agentLastAssistantMessage: 'Codex done.' })
  })

  it('allows confirmed process-exit completion while fresh hook state is still active', () => {
    setWorking({ prompt: 'agent crashed before its done hook' })

    complete({ agentCompletionSource: 'process-exit' })

    expectDispatched({
      source: 'agent-task-complete',
      worktreeId: 'wt-primary',
      paneKey,
      terminalTitle: 'codex'
    })
    expectUnread()
    const dispatchArgs = getLastNotificationDispatchArg()
    expect(dispatchArgs?.agentState).toBeUndefined()
    expect(dispatchArgs?.agentPrompt).toBeUndefined()
  })

  it('allows title-only completion after active hook status becomes stale', () => {
    setWorking({}, AGENT_STATUS_STALE_AFTER_MS + 1)

    complete({ terminalTitle: '/workspace/quirky' })

    expect(window.api.notifications.dispatch).toHaveBeenCalled()
    expect(mockState.markAgentAttentionUnread).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'wt-primary' })
    )
  })

  const dropped: { title: string; arrange: () => Partial<TerminalNotificationEvent> | void }[] = [
    {
      title: 'drops a host-stamped completion after a newer client turn starts',
      arrange: () => {
        claudeRow(6_000)
        return {
          terminalTitle: 'claude',
          agentStatusSnapshot: {
            ...claudeDone(2_000, 'previous turn'),
            localStateStartedAt: 5_000,
            turnCompletedAt: 2_000
          }
        }
      }
    },
    {
      title: 'drops a pane key when its tab is hydrated under another worktree',
      arrange: () => {
        mockState.tabsByWorktree = { 'wt-secondary': [{ id: 'tab-1' }] }
      }
    },
    {
      title: 'does not mark unread for a stale closed pane key when another pty in the tab is live',
      arrange: () => {
        mockState.agentStatusByPaneKey[stalePaneKey] = makeAgentStatus(stalePaneKey)
        return { paneKey: stalePaneKey }
      }
    },
    {
      title: 'drops a title-only completion when fresh hook state is still active',
      arrange: () => {
        setWorking({ prompt: 'still running' })
        return { terminalTitle: '✳ Launch UI and thumbnail generator' }
      }
    },
    {
      title: 'drops an explicitly named title completion when fresh hook identity is undefined',
      arrange: () => {
        setWorking({ agentType: undefined })
        return { terminalTitle: 'Claude Code done' }
      }
    },
    {
      title: 'drops an explicitly named title completion when fresh hook identity is unknown',
      arrange: () => {
        setWorking({ agentType: 'unknown' })
        return { terminalTitle: 'Claude Code done' }
      }
    },
    {
      title: 'drops a Pi title completion while compatible OMP hook status is active',
      arrange: () => {
        setWorking({ agentType: 'omp' })
        return { terminalTitle: 'Pi ready' }
      }
    },
    {
      title: 'drops a delayed completion snapshot when the pane has already started a newer turn',
      arrange: () => {
        const stateStartedAt = Date.now() - 10_000
        setWorking({ prompt: 'new prompt already running' }, 0)
        return {
          agentStatusSnapshot: { ...codexDone, prompt: 'previous prompt', stateStartedAt }
        }
      }
    },
    {
      title: 'drops accepted hook snapshots for an intentionally suppressed pty',
      arrange: () => {
        mockState.ptyIdsByTabId = {}
        mockState.agentStatusByPaneKey = {}
        mockState.suppressedPtyExitIds = { 'pty-1': true }
        return { agentStatusSnapshot: codexDone }
      }
    },
    {
      title: 'drops final-flush notifications for suppressed live ptys',
      arrange: () => {
        mockState.suppressedPtyExitIds = { 'pty-1': true }
        return bell
      }
    },
    {
      title: 'drops layout-fallback notifications when all tab PTYs are suppressed',
      arrange: () => {
        mockState.suppressedPtyExitIds = { 'pty-1': true }
        mockState.terminalLayoutsByTabId['tab-1'] = {
          root: { type: 'leaf', leafId: 'leaf-1' },
          activeLeafId: 'leaf-1',
          expandedLeafId: null,
          ptyIdsByLeafId: {}
        }
        return bell
      }
    },
    {
      title:
        'still drops stale notifications when neither pty liveness nor fresh hook status exists',
      arrange: () => {
        mockState.ptyIdsByTabId = {}
        mockState.agentStatusByPaneKey[paneKey] = {
          ...makeAgentStatus(paneKey),
          updatedAt: Date.now() - 11_000
        }
      }
    }
  ]

  it.each(dropped)('$title', ({ arrange }) => {
    complete(arrange() ?? {})

    expectNothingDelivered()
  })
})

describe('dispatchTerminalNotification for a workspace hidden by a Filters switch', () => {
  beforeEach(() => {
    mockState = resetNotificationDispatchMockState()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends no banner request, plays no sound and marks nothing unread while the setting is off', async () => {
    hideCliCreatedPrimary(false)
    complete({}, 'wt-primary')
    await Promise.resolve()
    expect(window.api.notifications.dispatch).not.toHaveBeenCalled()
    expect(mockState.markAgentAttentionUnread).not.toHaveBeenCalled()
    expect(playDesktopNotificationSound).not.toHaveBeenCalled()
  })

  it('notifies as before when Notify about hidden workspaces is on', async () => {
    hideCliCreatedPrimary(true)
    complete({}, 'wt-primary')
    await vi.waitFor(() => expect(playDesktopNotificationSound).toHaveBeenCalled())
    expect(window.api.notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'wt-primary', source: 'agent-task-complete' })
    )
    expect(mockState.markAgentAttentionUnread).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'wt-primary', subjectKey: PANE_KEY })
    )
  })

  it('leaves a bell from a visible workspace untouched', () => {
    hideCliCreatedPrimary(false)
    mockState.tabsByWorktree = { 'wt-secondary': [{ id: 'tab-1', ptyId: 'pty-1' }] }
    mockState.activeWorktreeId = 'wt-primary'
    dispatchTerminalNotification('wt-secondary', { source: 'terminal-bell', paneKey: PANE_KEY })
    expect(window.api.notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'wt-secondary', source: 'terminal-bell' })
    )
  })
})

// The hook lane hands main the row's verdict, read through the one accessor, so a terminal
// agent's StopFailure is worded "failed" rather than "finished".
describe('dispatchTerminalNotification verdict', () => {
  beforeEach(() => {
    mockState = resetNotificationDispatchMockState()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    [{ mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 1 } }, 'failure'],
    [{ mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: 1 } }, 'cancellation'],
    [{ interrupted: true }, 'cancellation'],
    [{}, undefined]
  ] as const)('passes %j as the turn outcome %s', (overrides, outcome) => {
    mockState.agentStatusByPaneKey[PANE_KEY] = makeAgentStatus(PANE_KEY, overrides)

    complete()

    expect(getLastNotificationDispatchArg()).toMatchObject({
      agentState: 'done',
      agentTurnOutcome: outcome
    })
  })
})
