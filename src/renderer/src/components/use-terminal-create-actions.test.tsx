// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientCreationActionAvailability } from '@/lib/client-creation-action-policy'
import { PI_BOLT_AGENT_ID } from '../../../shared/plugins/pi-bolt-agent-id'
import { useTerminalCreateActions } from './use-terminal-create-actions'
import type { TerminalColdActivationController } from './terminal-cold-activation'

const mocks = vi.hoisted(() => ({
  browserAvailability: {
    state: 'enabled',
    provider: 'local-client'
  } as ClientCreationActionAvailability,
  simulatorAvailability: {
    state: 'enabled',
    provider: 'local-client'
  } as ClientCreationActionAvailability,
  state: {} as Record<string, unknown>,
  toastError: vi.fn(),
  createBrowserTab: vi.fn(),
  createTab: vi.fn(),
  openNewBrowserTabInActiveWorkspace: vi.fn(),
  openMobileEmulatorTab: vi.fn(),
  launchChat: vi.fn(),
  launchAgent: vi.fn()
}))

vi.mock('../store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => mocks.toastError(...args), message: vi.fn() }
}))
vi.mock('@/lib/client-creation-action-policy', () => ({
  getClientCreationActionPolicy: () => ({
    'managed-browser': mocks.browserAvailability,
    'mobile-emulator': mocks.simulatorAvailability
  })
}))
vi.mock('@/lib/focus-terminal-tab-surface', () => ({ focusTerminalTabSurface: vi.fn() }))
vi.mock('@/runtime/web-runtime-browser-creation', () => ({
  createWebRuntimeSessionBrowserTab: vi.fn()
}))
vi.mock('@/runtime/web-runtime-terminal-creation', () => ({
  createWebRuntimeSessionTerminal: vi.fn()
}))
vi.mock('@/runtime/web-runtime-session-environment', () => ({
  isWebRuntimeSessionActive: () => false
}))
vi.mock('@/lib/open-mobile-emulator-tab', () => ({
  openMobileEmulatorTab: (...args: unknown[]) => mocks.openMobileEmulatorTab(...args)
}))
vi.mock('@/lib/launch-agent-in-new-tab', () => ({
  launchAgentInNewTab: (...args: unknown[]) => mocks.launchAgent(...args)
}))
vi.mock('@/lib/launch-chat-in-new-tab', () => ({
  launchChatInNewTab: (...args: unknown[]) => mocks.launchChat(...args),
  chatLaunchRefusalText: (reason: string) => `refused: ${reason}`
}))
vi.mock('@/lib/duplicate-browser-tab-options', () => ({
  buildDuplicatedBrowserTabOptions: () => ({})
}))
vi.mock('@/runtime/remote-browser-tab-ownership', () => ({
  browserWorkspaceHasRemoteOwner: () => false
}))
vi.mock('./tab-bar/tab-create-entry-action', () => ({ openTabBarEntry: vi.fn() }))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('./terminal-workspace-model', () => ({
  getActiveWorktreeRuntimeEnvironmentId: () => null
}))

const WORKTREE_ID = 'repo-1::/repo/worktree'

function renderActions() {
  return renderHook(() =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these controller fields.
    useTerminalCreateActions({
      activeWorktreeId: WORKTREE_ID,
      createBrowserTab: mocks.createBrowserTab,
      createTab: mocks.createTab,
      openNewBrowserTabInActiveWorkspace: mocks.openNewBrowserTabInActiveWorkspace,
      openNewMarkdownInActiveWorkspace: vi.fn(),
      openNewTerminalTabInActiveWorkspace: vi.fn(),
      setActiveTabType: vi.fn()
    } as unknown as TerminalColdActivationController)
  ).result.current
}

describe('useTerminalCreateActions creation gates', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.browserAvailability = { state: 'enabled', provider: 'local-client' }
    mocks.simulatorAvailability = { state: 'enabled', provider: 'local-client' }
    mocks.state = {
      activeGroupIdByWorktree: {},
      groupsByWorktree: {},
      browserDefaultUrl: 'about:blank',
      browserTabsByWorktree: { [WORKTREE_ID]: [{ id: 'browser-1', url: 'https://example.com' }] }
    }
  })

  it('toasts instead of creating a browser tab when the provider forbids it', () => {
    mocks.browserAvailability = { state: 'hidden', reason: 'no browser here' }
    renderActions().handleNewBrowserTab()
    expect(mocks.toastError).toHaveBeenCalledWith('no browser here')
    expect(mocks.createBrowserTab).not.toHaveBeenCalled()
  })

  it('toasts instead of duplicating a browser tab when the provider forbids it', () => {
    mocks.browserAvailability = { state: 'hidden', reason: 'no browser here' }
    renderActions().handleDuplicateBrowserTab('browser-1', 'unified-browser-1')
    expect(mocks.toastError).toHaveBeenCalledWith('no browser here')
    expect(mocks.createBrowserTab).not.toHaveBeenCalled()
  })

  it('reports a rejected workspace browser open instead of leaving it unhandled', async () => {
    mocks.state.activeGroupIdByWorktree = { [WORKTREE_ID]: 'group-1' }
    mocks.openNewBrowserTabInActiveWorkspace.mockRejectedValue(new Error('runtime says no'))
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    renderActions().handleNewBrowserTab()
    await new Promise((resolve) => setTimeout(resolve, 0))
    process.off('unhandledRejection', unhandled)
    expect(mocks.toastError).toHaveBeenCalledWith('runtime says no')
    expect(unhandled).not.toHaveBeenCalled()
  })

  it('reports a rejected simulator open instead of leaving it unhandled', async () => {
    mocks.openMobileEmulatorTab.mockRejectedValue(new Error('emulator says no'))
    renderActions().handleNewSimulatorTab()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mocks.toastError).toHaveBeenCalledWith('emulator says no')
  })

  it('appends a shell-override terminal to the saved order, dropping repeated ids', () => {
    const setTabBarOrder = vi.fn()
    const terminals = [{ id: 'term-a' }]
    mocks.state = {
      ...mocks.state,
      tabsByWorktree: { [WORKTREE_ID]: terminals },
      openFiles: [],
      tabBarOrderByWorktree: { [WORKTREE_ID]: ['browser-1', 'term-a', 'browser-1'] },
      setTabBarOrder
    }
    mocks.createTab.mockImplementation(
      (_worktreeId: string, _groupId: undefined, _shell: undefined, options: { id: string }) => {
        terminals.push({ id: options.id })
      }
    )
    renderActions().handleNewTab()
    expect(mocks.createTab).toHaveBeenCalledWith(WORKTREE_ID, undefined, undefined, {
      id: expect.any(String)
    })
    const tabId = mocks.createTab.mock.calls[0][3].id
    expect(setTabBarOrder).toHaveBeenCalledWith(WORKTREE_ID, ['browser-1', 'term-a', tabId])
  })

  describe('the new agent tab shortcut', () => {
    const context = { groupId: 'group-1', focusIntent: { request: vi.fn(), cancel: vi.fn() } }

    it('opens an agent in a terminal, as an explicit terminal request', () => {
      mocks.launchAgent.mockReturnValue({ surface: { kind: 'local-terminal', tabId: 'tab-1' } })

      renderActions().handleNewAgentTab('codex', context)

      expect(mocks.launchAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          agent: 'codex',
          worktreeId: WORKTREE_ID,
          requestedSurface: 'terminal',
          groupId: 'group-1'
        })
      )
      expect(mocks.launchChat).not.toHaveBeenCalled()
    })

    it('opens a chat when the shortcut resolved to Chat', () => {
      mocks.launchChat.mockResolvedValue({ kind: 'opened', tabId: 'chat-tab', launch: {} })

      renderActions().handleNewAgentTab('chat', context)

      expect(mocks.launchChat).toHaveBeenCalledWith(
        expect.objectContaining({
          worktreeId: WORKTREE_ID,
          groupId: 'group-1',
          focusIntent: context.focusIntent,
          launchSource: 'shortcut'
        })
      )
      expect(mocks.launchAgent).not.toHaveBeenCalled()
    })

    it('opens an explicit Pi-Bolt chat when the shortcut names its engine', () => {
      mocks.launchChat.mockResolvedValue({ kind: 'opened', tabId: 'chat-tab', launch: {} })

      renderActions().handleNewAgentTab('chat', context, PI_BOLT_AGENT_ID)

      expect(mocks.launchChat).toHaveBeenCalledWith(
        expect.objectContaining({
          worktreeId: WORKTREE_ID,
          engine: PI_BOLT_AGENT_ID,
          launchSource: 'shortcut'
        })
      )
      expect(mocks.launchAgent).not.toHaveBeenCalled()
    })

    it('says why a chat that cannot start here did not, and opens no terminal', async () => {
      mocks.launchChat.mockResolvedValue({ kind: 'refused', reason: 'remote-execution-host' })

      renderActions().handleNewAgentTab('chat', context)

      await vi.waitFor(() =>
        expect(mocks.toastError).toHaveBeenCalledWith('refused: remote-execution-host')
      )
      expect(mocks.launchAgent).not.toHaveBeenCalled()
    })
  })
})
