import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubHeadlessReact } from '../tab-bar/tab-bar-windows-shell-launch-render-stubs'
import { stubRuntimeEnvironmentBridge } from '../../runtime/runtime-environment-bridge-fixture'
import { createActiveWorkspaceTerminalActions } from '@/store/terminals/terminal-active-workspace-creation'
import type { AppState } from '@/store/types'

const mocks = vi.hoisted(() => ({
  createTab: vi.fn(),
  setActiveTab: vi.fn(),
  setActiveTabType: vi.fn(),
  setActiveWorktree: vi.fn(),
  focusGroup: vi.fn(),
  createBrowserTab: vi.fn(),
  createEmptySplitGroup: vi.fn(),
  openNewBrowserTabInActiveWorkspace: vi.fn(),
  openNewMarkdownInActiveWorkspace: vi.fn(),
  setTabBarOrder: vi.fn(),
  runtimeEnvironmentIdWithLegacyFallbackUnlessTwin: vi.fn(),
  focusTerminalTabSurface: vi.fn(),
  runtimeCall: vi.fn()
}))

vi.mock('react', async () => await stubHeadlessReact())

vi.mock('@/lib/worktree-runtime-owner', () => ({
  runtimeEnvironmentIdWithLegacyFallbackUnlessTwin:
    mocks.runtimeEnvironmentIdWithLegacyFallbackUnlessTwin
}))
vi.mock('@/lib/runtime-session-mirror-owners', () => ({
  getRuntimeSessionMirrorEnvironmentIds: () => []
}))

vi.mock('@/lib/worktree-operation-route', () => ({
  resolveWorktreeOperationRouteResult: () => ({
    kind: 'resolved',
    route: { runtimeEnvironmentId: null }
  })
}))

vi.mock('@/lib/focus-terminal-tab-surface', () => ({
  focusTerminalTabSurface: mocks.focusTerminalTabSurface
}))

const WORKTREE_ID = 'repo::/checkout'
const GROUP_ID = 'group-1'
const FOCUSED_ENVIRONMENT_ID = 'arch-dev'

const storeState = {
  settings: { activeRuntimeEnvironmentId: FOCUSED_ENVIRONMENT_ID },
  activeWorktreeId: WORKTREE_ID,
  activeWorkspaceExecutionHostId: 'local' as string | null,
  browserTabsByWorktree: {},
  browserPagesByWorkspace: {},
  remoteBrowserPageHandlesByPageId: {},
  openFiles: [],
  tabsByWorktree: {},
  tabBarOrderByWorktree: {},
  setTabBarOrder: mocks.setTabBarOrder,
  createTab: mocks.createTab,
  setActiveTab: mocks.setActiveTab,
  setActiveTabType: mocks.setActiveTabType,
  setActiveWorktree: mocks.setActiveWorktree,
  focusGroup: mocks.focusGroup,
  createBrowserTab: mocks.createBrowserTab,
  createEmptySplitGroup: mocks.createEmptySplitGroup,
  openNewBrowserTabInActiveWorkspace: mocks.openNewBrowserTabInActiveWorkspace,
  openNewMarkdownInActiveWorkspace: mocks.openNewMarkdownInActiveWorkspace,
  ...createActiveWorkspaceTerminalActions(vi.fn(), (): AppState => {
    // SAFETY: the production command reads only the supplied fixture fields.
    return storeState as unknown as AppState
  })
}

const useAppStore = Object.assign(
  (selector?: (state: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState,
  {
    getState: () => storeState,
    setState: vi.fn(),
    subscribe: vi.fn()
  }
)

vi.mock('../../store', () => ({ useAppStore }))

/**
 * The "+" menu's shell rows on a workspace that no runtime environment owns. The remote
 * runtime is connected and focused, which is the whole trap: an unowned workspace must
 * still open its shell locally instead of asking that runtime to resolve a selector it
 * has never heard of (#16444).
 */
describe('tab group "+" menu shell launch on a locally-owned workspace', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    storeState.activeWorkspaceExecutionHostId = 'local'
    mocks.createTab.mockImplementation((_worktreeId, _groupId, _shell, options) => ({
      id: options.id
    }))
    mocks.runtimeEnvironmentIdWithLegacyFallbackUnlessTwin.mockReturnValue(null)
    stubRuntimeEnvironmentBridge({ call: mocks.runtimeCall })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens the shell locally without consulting the focused runtime environment', async () => {
    const { useTabGroupCreationCommands } = await import('./useTabGroupCreationCommands')
    const commands = useTabGroupCreationCommands({
      groupId: GROUP_ID,
      worktreeId: WORKTREE_ID,
      worktreeState: { mobileEmulatorEnabled: false } as never
    })

    commands.newTerminalWithShell('/bin/bash')
    await vi.waitFor(() => expect(mocks.createTab).toHaveBeenCalled())

    expect(mocks.runtimeCall).not.toHaveBeenCalled()
    expect(mocks.createTab).toHaveBeenCalledWith(WORKTREE_ID, GROUP_ID, '/bin/bash', {
      id: expect.any(String)
    })
    expect(mocks.setActiveTab).toHaveBeenCalledWith(mocks.createTab.mock.calls[0][3].id)
  })

  it('leaves the workspace on its own execution host', async () => {
    const { useTabGroupCreationCommands } = await import('./useTabGroupCreationCommands')
    const commands = useTabGroupCreationCommands({
      groupId: GROUP_ID,
      worktreeId: WORKTREE_ID,
      worktreeState: { mobileEmulatorEnabled: false } as never
    })

    commands.newTerminalWithShell('/bin/bash')
    await vi.waitFor(() => expect(mocks.createTab).toHaveBeenCalled())

    // Latching the workspace onto the focused runtime is what silently broke the next Ctrl+T.
    expect(mocks.setActiveWorktree).not.toHaveBeenCalled()
    expect(storeState.activeWorkspaceExecutionHostId).toBe('local')
  })
})
