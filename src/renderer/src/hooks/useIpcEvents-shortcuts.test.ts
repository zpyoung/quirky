import { describe, expect, it, vi } from 'vitest'
import { toggleAgentDashboardFromShortcut } from './ipc-events/agent-dashboard-command'
import {
  buildNewWorkspaceShortcutModalData,
  openNewWorkspaceFromShortcut
} from './ipc-events/new-workspace-command'
import {
  createHarnessStoreState,
  loadIpcEventsHarness,
  type HarnessStoreState
} from './ipc-events-test-harness'
import type * as CmdJRowIndexJump from '@/lib/cmd-j-row-index-jump'

type CmdJRowIndexJumpModule = typeof CmdJRowIndexJump

describe('useIpcEvents digit-chord routing while Cmd+J is open', () => {
  function createPaletteState(activeModal: string | null): HarnessStoreState {
    return createHarnessStoreState({
      tabsByWorktree: {},
      activeModal,
      activeView: 'terminal'
    })
  }

  // Why imported after the harness: it resets the module registry, so the bus the hook publishes on
  // is only the same instance when it's loaded on the far side of that reset.
  async function loadRowJumpBus(): Promise<CmdJRowIndexJumpModule> {
    return import('@/lib/cmd-j-row-index-jump')
  }

  async function rowJumpsDuring(chord: () => void): Promise<number[]> {
    const rowJumps: number[] = []
    const unsubscribe = (await loadRowJumpBus()).subscribeCmdJRowIndexJump((index) =>
      rowJumps.push(index)
    )
    chord()
    unsubscribe()
    return rowJumps
  }

  it('routes the workspace digit chord to the palette instead of switching workspaces', async () => {
    const harness = await loadIpcEventsHarness(createPaletteState('worktree-palette'))
    harness.useIpcEvents()
    const rowJumps = await rowJumpsDuring(() => harness.jumpToWorktreeIndex(2))

    expect(rowJumps).toEqual([2])
  })

  it('leaves the workspace jump alone when the palette is closed', async () => {
    const harness = await loadIpcEventsHarness(createPaletteState(null), {
      visibleWorktreeIds: ['wt-a', 'wt-b', 'wt-c']
    })
    harness.useIpcEvents()
    const rowJumps = await rowJumpsDuring(() => harness.jumpToWorktreeIndex(2))

    expect(rowJumps).toEqual([])
    // Why assert the activation and not just the silent bus: a premature return would also emit nothing.
    expect(harness.activateAndRevealWorkspace).toHaveBeenCalledWith('wt-c', {
      navigationIntent: 'user-open',
      showWorkspaceList: true
    })
  })

  it('routes duplicate ids at different positions to their rendered hosts', async () => {
    const harness = await loadIpcEventsHarness(createPaletteState(null), {
      visibleWorktreeTargets: [
        { id: 'repo::path', executionHostId: 'local' },
        { id: 'repo::path', executionHostId: 'ssh:box' }
      ]
    })
    harness.useIpcEvents()

    harness.jumpToWorktreeIndex(1)

    expect(harness.activateAndRevealWorkspace).toHaveBeenCalledWith('repo::path', {
      navigationIntent: 'user-open',
      showWorkspaceList: true,
      executionHostId: 'ssh:box'
    })
  })

  it('drops the tab digit chord rather than switching tabs behind the overlay', async () => {
    const storeState = createPaletteState('worktree-palette')
    const harness = await loadIpcEventsHarness(storeState)
    harness.useIpcEvents()

    harness.jumpToTabIndex(1)

    expect(storeState.setActiveTab).not.toHaveBeenCalled()
  })

  it('stops delivering row jumps after unsubscribe', async () => {
    const { emitCmdJRowIndexJump, subscribeCmdJRowIndexJump } = await loadRowJumpBus()
    const seen: number[] = []
    const unsubscribe = subscribeCmdJRowIndexJump((index) => seen.push(index))

    emitCmdJRowIndexJump(0)
    unsubscribe()
    emitCmdJRowIndexJump(1)

    expect(seen).toEqual([0])
  })
})

const LINEAR_ISSUE_TASK_PAGE = {
  openLinearIssue: {
    id: 'issue-1',
    identifier: 'ENG-123',
    title: 'Fix Linear context handoff',
    description: 'Pass the active issue into the agent prompt.',
    url: 'https://linear.app/acme/issue/ENG-123/fix-linear-context-handoff',
    state: { name: 'Todo', type: 'unstarted', color: '#999999' },
    team: { id: 'team-1', name: 'Engineering', key: 'ENG' },
    labels: [],
    labelIds: [],
    priority: 3,
    estimate: null,
    updatedAt: '2026-05-29T12:00:00.000Z'
  }
}

describe('buildNewWorkspaceShortcutModalData', () => {
  it('carries the active Linear issue into the Cmd+N composer', () => {
    const data = buildNewWorkspaceShortcutModalData({
      activeView: 'tasks',
      taskPageData: LINEAR_ISSUE_TASK_PAGE
    } as never)

    expect(data.prefilledName).toBe('eng-123-fix-linear-context-handoff')
    expect(data.linkedWorkItem).toMatchObject({
      type: 'issue',
      number: 0,
      title: 'Fix Linear context handoff',
      url: 'https://linear.app/acme/issue/ENG-123/fix-linear-context-handoff',
      linearIdentifier: 'ENG-123'
    })
  })

  it('does not reuse stale task context outside the Tasks view', () => {
    const data = buildNewWorkspaceShortcutModalData({
      activeView: 'terminal',
      taskPageData: LINEAR_ISSUE_TASK_PAGE
    } as never)

    expect(data).toEqual({})
  })
})

describe('openNewWorkspaceFromShortcut', () => {
  it('opens the composer even when no project has been added yet', () => {
    const openModal = vi.fn()

    openNewWorkspaceFromShortcut({
      activeModal: 'none',
      activeView: 'terminal',
      taskPageData: {},
      openModal
    } as never)

    expect(openModal).toHaveBeenCalledWith('new-workspace-composer', {})
  })

  it('does not reopen the composer when it is already active', () => {
    const openModal = vi.fn()

    openNewWorkspaceFromShortcut({
      activeModal: 'new-workspace-composer',
      activeView: 'terminal',
      taskPageData: {},
      openModal
    } as never)

    expect(openModal).not.toHaveBeenCalled()
  })
})

function makeState(
  overrides: {
    activeView?: string
    experimentEnabled?: boolean
    mode?: 'in-window' | 'popout'
    drawerOpen?: boolean
  } = {}
) {
  return {
    activeView: overrides.activeView ?? 'terminal',
    settings: {
      experimentalAgentDashboardPopout: overrides.experimentEnabled ?? true,
      experimentalAgentDashboardMode: overrides.mode ?? 'in-window'
    },
    agentDashboardDrawerOpen: overrides.drawerOpen ?? false,
    setSidebarOpen: vi.fn(),
    setAgentDashboardDrawerOpen: vi.fn()
  }
}

describe('toggleAgentDashboardFromShortcut', () => {
  it('stays inert while the Agent Dashboard experiment is off', () => {
    const state = makeState({ experimentEnabled: false })
    const openPopout = vi.fn()

    toggleAgentDashboardFromShortcut(state as never, openPopout)

    expect(openPopout).not.toHaveBeenCalled()
    expect(state.setAgentDashboardDrawerOpen).not.toHaveBeenCalled()
    expect(state.setSidebarOpen).not.toHaveBeenCalled()
  })

  it('stays inert in the Settings view', () => {
    const state = makeState({ activeView: 'settings' })
    const openPopout = vi.fn()

    toggleAgentDashboardFromShortcut(state as never, openPopout)

    expect(openPopout).not.toHaveBeenCalled()
    expect(state.setAgentDashboardDrawerOpen).not.toHaveBeenCalled()
  })

  it('opens the pop-out window in popout mode without touching the drawer', () => {
    const state = makeState({ mode: 'popout' })
    const openPopout = vi.fn()

    toggleAgentDashboardFromShortcut(state as never, openPopout)

    expect(openPopout).toHaveBeenCalledOnce()
    expect(state.setAgentDashboardDrawerOpen).not.toHaveBeenCalled()
    expect(state.setSidebarOpen).not.toHaveBeenCalled()
  })

  it('reveals the sidebar when opening the in-window drawer', () => {
    const state = makeState({ drawerOpen: false })

    toggleAgentDashboardFromShortcut(state as never, vi.fn())

    expect(state.setSidebarOpen).toHaveBeenCalledWith(true)
    expect(state.setAgentDashboardDrawerOpen).toHaveBeenCalledWith(true)
  })

  it('leaves the sidebar alone when closing the in-window drawer', () => {
    // Why: forcing the sidebar open on close would re-reveal a panel the user
    // just dismissed, and the drawer's own collapse effect would fight it.
    const state = makeState({ drawerOpen: true })

    toggleAgentDashboardFromShortcut(state as never, vi.fn())

    expect(state.setAgentDashboardDrawerOpen).toHaveBeenCalledWith(false)
    expect(state.setSidebarOpen).not.toHaveBeenCalled()
  })
})
