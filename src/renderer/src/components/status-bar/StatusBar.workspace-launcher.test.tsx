// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { TOGGLE_FLOATING_TERMINAL_EVENT } from '@/lib/floating-terminal'
import { StatusBarSurface } from './StatusBarSurface'

const mocks = vi.hoisted(() => ({
  avatar: true,
  launcher: true,
  openAvatar: vi.fn()
}))
vi.mock('./use-status-bar-controller', () => ({
  useStatusBarController: () => ({
    avatarWorkspaceEnabled: mocks.avatar,
    showFloatingTerminalToggle: mocks.launcher,
    floatingTerminalActionLabel: 'Show Floating Workspace',
    floatingTerminalShortcut: 'Cmd+`',
    anyVisible: false,
    hasVisibleUsageMeters: false,
    isEmptyUsageState: false,
    rosterProviders: [],
    collapsedUsageProviders: [],
    statusBarUsageMode: 'compact',
    usagePercentageDisplay: 'used',
    segmentsIconOnly: false
  })
}))
vi.mock('../avatar/avatar-workspace', () => ({
  useAvatarWorkspaceEnabled: () => mocks.avatar
}))
vi.mock('../avatar/use-avatar-state', () => ({ useAvatarState: () => ({ state: null }) }))
vi.mock('../avatar/open-avatar-tab', () => ({ openAvatarTab: mocks.openAvatar }))
vi.mock('../avatar/AvatarWorkspaceLauncherMenu', () => ({
  AvatarWorkspaceLauncherMenu: ({ children }: { children: React.ReactNode }) => children
}))
vi.mock('./CaffeinateStatusSegment', () => ({ CaffeinateStatusSegment: () => null }))
vi.mock('./RemoteServerUpdateStatusSegment', () => ({
  RemoteServerUpdateStatusSegment: () => null
}))
vi.mock('./AgentCliUpdateStatusSegment', () => ({ AgentCliUpdateStatusSegment: () => null }))
vi.mock('./SkillUpdateStatusSegment', () => ({ SkillUpdateStatusSegment: () => null }))
vi.mock('./NativeChatResumeStatusSegment', () => ({ NativeChatResumeStatusSegment: () => null }))
vi.mock('./UpdateStatusSegment', () => ({ UpdateStatusSegment: () => null }))
vi.mock('./GitBlameStatusSegment', () => ({ GitBlameStatusSegment: () => null }))
vi.mock('./StatusBarVisibilityMenu', () => ({ StatusBarVisibilityMenu: () => null }))
vi.mock('../plugin-tab/PluginNativeSlots', () => ({ PluginStatusSlots: () => null }))
vi.mock('../floating-terminal/FloatingTerminalIconContextMenu', () => ({
  FloatingTerminalIconContextMenu: ({ children }: { children: React.ReactNode }) => children
}))

function mount() {
  return render(
    <TooltipProvider>
      <StatusBarSurface floatingTerminalOpen />
    </TooltipProvider>
  )
}

beforeEach(() => {
  mocks.avatar = true
  mocks.launcher = true
  mocks.openAvatar.mockClear()
})
afterEach(cleanup)

describe('status bar workspace launcher', () => {
  it('uses one Avatar launcher, even while a tool is already open', () => {
    const view = mount()
    expect(view.container.querySelectorAll('[data-floating-terminal-toggle]')).toHaveLength(1)
    fireEvent.click(screen.getByTestId('avatar-status-segment'))
    expect(mocks.openAvatar).toHaveBeenCalledTimes(1)
  })

  it('does not add a separate Avatar destination when the floating launcher is configured', () => {
    mocks.launcher = false
    const view = mount()
    expect(view.container.querySelectorAll('[data-floating-terminal-toggle]')).toHaveLength(0)
    expect(screen.queryByTestId('avatar-status-segment')).toBeNull()
  })

  it('keeps the tools-only launcher on the workspace toggle path', () => {
    mocks.avatar = false
    const listener = vi.fn()
    window.addEventListener(TOGGLE_FLOATING_TERMINAL_EVENT, listener)
    try {
      const view = mount()
      expect(view.container.querySelectorAll('[data-floating-terminal-toggle]')).toHaveLength(1)
      expect(screen.queryByTestId('avatar-status-segment')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Show Floating Workspace' }))
      expect(listener).toHaveBeenCalledTimes(1)
      expect(mocks.openAvatar).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener(TOGGLE_FLOATING_TERMINAL_EVENT, listener)
    }
  })
})
