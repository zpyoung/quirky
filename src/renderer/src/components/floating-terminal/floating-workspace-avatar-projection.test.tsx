// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { FLOATING_TERMINAL_WORKTREE_ID as workspace } from '../../../../shared/constants'
import { createGlobalSettingsFixture } from '../../../../shared/global-settings-test-fixture'
import type { Tab, TabGroupLayoutNode } from '../../../../shared/tab-types'
import { useFloatingAvatarSelection } from './floating-workspace-avatar-selection'
import { useFloatingWorkspaceChromeModel } from './use-floating-workspace-chrome-model'
import { FloatingWorkspacePaneSwitcher } from './FloatingWorkspacePaneSwitcher'
import {
  WorkspacePaneProjectionContext,
  useProjectedPaneGroups
} from '../tab-group/workspace-pane-projection'
import { activateTabNumberShortcut } from '@/lib/tab-number-shortcuts'
import { switchFloatingWorkspaceTab } from '@/lib/floating-workspace-terminal-actions'

const avatar = vi.hoisted(() => ({ enabled: true, generation: 0 }))
vi.mock('@/components/avatar/avatar-workspace', () => ({
  useAvatarWorkspaceEnabled: () => avatar.enabled,
  useAvatarWorkspaceFocusRequest: () => avatar.generation
}))

const initialState = useAppStore.getState()
const split: TabGroupLayoutNode = {
  type: 'split',
  direction: 'horizontal',
  ratio: 0.5,
  first: { type: 'leaf', groupId: 'original' },
  second: { type: 'leaf', groupId: 'notes' }
}
function tool(id: string, groupId = 'original'): Tab {
  return {
    id,
    entityId: id,
    groupId,
    worktreeId: workspace,
    contentType: 'plugin',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}
function restoreTools(): void {
  useAppStore.setState({
    unifiedTabsByWorktree: { [workspace]: [tool('tool'), tool('note', 'notes')] },
    groupsByWorktree: {
      [workspace]: [
        { id: 'original', worktreeId: workspace, activeTabId: 'tool', tabOrder: ['tool'] },
        { id: 'notes', worktreeId: workspace, activeTabId: 'note', tabOrder: ['note'] }
      ]
    },
    activeGroupIdByWorktree: { [workspace]: 'notes' },
    layoutByWorktree: { [workspace]: split }
  })
}
function NarrowPaneSwitcher(): React.JSX.Element {
  const model = useFloatingWorkspaceChromeModel(420, 700)
  return (
    <WorkspacePaneProjectionContext.Provider value={model.paneProjection}>
      <FloatingWorkspacePaneSwitcher
        groupIds={model.groupIds}
        focusedGroupId={model.focusedGroupId}
        originalGroupId={model.originalGroupId}
        avatarEnabled={model.avatarEnabled}
      />
    </WorkspacePaneProjectionContext.Provider>
  )
}

beforeEach(() => {
  avatar.enabled = true
  useFloatingAvatarSelection.setState({
    enabled: false,
    toolsEnabled: true,
    selected: null,
    originalGroupId: null
  })
  useAppStore.setState({
    settings: createGlobalSettingsFixture({ floatingTerminalEnabled: true }),
    tabsByWorktree: {},
    browserTabsByWorktree: {},
    openFiles: [],
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    layoutByWorktree: {},
    activeGroupIdByWorktree: {}
  })
})
afterEach(() => {
  cleanup()
  useAppStore.setState(initialState)
})

describe('floating Avatar projection', () => {
  it('starts in chat without creating a tool, then preserves restored selection and splits', () => {
    const hook = renderHook(() => useFloatingWorkspaceChromeModel(1000, 700))
    expect(hook.result.current.avatarSelected).toBe(true)
    expect(hook.result.current.activeTab).toBeNull()
    expect(useAppStore.getState().unifiedTabsByWorktree[workspace]).toBeUndefined()
    hook.unmount()
    useFloatingAvatarSelection.setState({ selected: null })
    restoreTools()
    const restored = renderHook(() => useFloatingWorkspaceChromeModel(1000, 700))
    expect(restored.result.current.avatarSelected).toBe(false)
    expect(restored.result.current.activeTab?.id).toBe('note')
    expect(restored.result.current.visibleLayout).toBe(split)
  })

  it('consumes launcher requests after unmount, without changing the persisted tool selection', () => {
    restoreTools()
    avatar.generation += 1
    const hook = renderHook(() => useFloatingWorkspaceChromeModel(1000, 700))
    expect(hook.result.current.avatarSelected).toBe(true)
    expect(hook.result.current.activeTab).toBeNull()
    expect(useAppStore.getState().groupsByWorktree[workspace]?.[0]?.activeTabId).toBe('tool')
    act(() => useAppStore.getState().activateTab('tool'))
    expect(hook.result.current.avatarSelected).toBe(false)
    expect(hook.result.current.activeTab?.id).toBe('tool')
    hook.unmount()
    const reopened = renderHook(() => useFloatingWorkspaceChromeModel(1000, 700))
    expect(reopened.result.current.avatarSelected).toBe(false)
    expect(reopened.result.current.activeTab?.id).toBe('tool')
    act(() => {
      avatar.generation += 1
      reopened.rerender()
    })
    expect(reopened.result.current.avatarSelected).toBe(true)
  })

  it('narrows to the focused leaf, masks hidden overlays and restores the saved split', () => {
    restoreTools()
    const hook = renderHook(({ width }) => useFloatingWorkspaceChromeModel(width, 700), {
      initialProps: { width: 1000 }
    })
    act(() => hook.result.current.selectAvatar())
    act(() => useAppStore.getState().focusGroup(workspace, 'notes'))
    hook.rerender({ width: 420 })
    expect(hook.result.current.visibleLayout).toEqual({ type: 'leaf', groupId: 'notes' })
    expect([...hook.result.current.paneProjection.visibleToolGroupIds]).toEqual(['notes'])
    const projection = hook.result.current.paneProjection
    const groups = useAppStore.getState().groupsByWorktree[workspace] ?? []
    const overlays = renderHook(() => useProjectedPaneGroups(workspace, groups), {
      wrapper: ({ children }) => (
        <WorkspacePaneProjectionContext.Provider value={projection}>
          {children}
        </WorkspacePaneProjectionContext.Provider>
      )
    })
    expect(overlays.result.current.map((group) => group.activeTabId)).toEqual([null, 'note'])
    expect(groups.map((group) => group.activeTabId)).toEqual(['tool', 'note'])
    hook.rerender({ width: 1000 })
    expect(hook.result.current.visibleLayout).toBe(split)
    expect(hook.result.current.focusedGroupId).toBe('notes')
    expect(useAppStore.getState().layoutByWorktree[workspace]).toBe(split)
  })

  it.each(['original', 'notes'])(
    'selects chat from the narrow Avatar pane button with a tool active and %s focused',
    (focusedGroupId) => {
      restoreTools()
      useAppStore.getState().focusGroup(workspace, focusedGroupId)
      const view = render(<NarrowPaneSwitcher />)
      expect(useFloatingAvatarSelection.getState().selected).toBe(false)
      expect(useAppStore.getState().getActiveTab(workspace)?.id).toBe(
        focusedGroupId === 'original' ? 'tool' : 'note'
      )

      fireEvent.click(view.getByRole('button', { name: 'Avatar pane' }))
      expect(useFloatingAvatarSelection.getState().selected).toBe(true)
      expect(useAppStore.getState().activeGroupIdByWorktree[workspace]).toBe('original')
      expect(useAppStore.getState().getActiveTab(workspace)).toBeNull()
      expect(useAppStore.getState().groupsByWorktree[workspace]?.[0]?.activeTabId).toBe('tool')
      expect(useAppStore.getState().unifiedTabsByWorktree[workspace]?.map((tab) => tab.id)).toEqual(
        ['tool', 'note']
      )

      fireEvent.click(view.getByRole('button', { name: 'note' }))
      expect(useAppStore.getState().activeGroupIdByWorktree[workspace]).toBe('notes')
      expect(useAppStore.getState().getActiveTab(workspace)?.id).toBe('note')
      expect(useFloatingAvatarSelection.getState().selected).toBe(true)

      fireEvent.click(view.getByRole('button', { name: 'Avatar pane' }))
      expect(useAppStore.getState().getActiveTab(workspace)).toBeNull()
      act(() => useAppStore.getState().activateTab('tool'))
      expect(useFloatingAvatarSelection.getState().selected).toBe(false)
      expect(useAppStore.getState().getActiveTab(workspace)?.id).toBe('tool')
      expect(useAppStore.getState().layoutByWorktree[workspace]).toBe(split)
    }
  )

  it('switches the original and other narrow panes as tools when Avatar is disabled', () => {
    restoreTools()
    avatar.enabled = false
    const view = render(<NarrowPaneSwitcher />)
    expect(view.queryByRole('button', { name: 'Avatar pane' })).toBeNull()

    fireEvent.click(view.getByRole('button', { name: 'tool' }))
    expect(useAppStore.getState().activeGroupIdByWorktree[workspace]).toBe('original')
    expect(useAppStore.getState().getActiveTab(workspace)?.id).toBe('tool')
    expect(useFloatingAvatarSelection.getState().selected).toBe(false)

    fireEvent.click(view.getByRole('button', { name: 'note' }))
    expect(useAppStore.getState().activeGroupIdByWorktree[workspace]).toBe('notes')
    expect(useAppStore.getState().getActiveTab(workspace)?.id).toBe('note')
    expect(useAppStore.getState().layoutByWorktree[workspace]).toBe(split)
  })

  it('projects chat alone when tools are disabled without discarding saved tools', () => {
    restoreTools()
    const hook = renderHook(() => useFloatingWorkspaceChromeModel(1000, 700))
    act(() =>
      useAppStore.setState({
        settings: createGlobalSettingsFixture({ floatingTerminalEnabled: false })
      })
    )
    expect(hook.result.current.visibleLayout).toEqual({ type: 'leaf', groupId: 'original' })
    expect(hook.result.current.avatarSelected).toBe(true)
    expect(hook.result.current.activeTab).toBeNull()
    expect(hook.result.current.paneProjection.visibleToolGroupIds.size).toBe(0)
    expect(useAppStore.getState().unifiedTabsByWorktree[workspace]).toHaveLength(2)
    expect(activateTabNumberShortcut(1, workspace)).toBe(false)
    act(() => {
      avatar.enabled = false
      hook.rerender()
    })
    expect(hook.result.current.paneProjection.avatarGroupId).toBeNull()
  })

  it('numbers Avatar first and cycles all types without selecting its hidden tool', () => {
    restoreTools()
    const hook = renderHook(() => useFloatingWorkspaceChromeModel(1000, 700))
    act(() => useAppStore.getState().focusGroup(workspace, 'original'))
    act(() => {
      expect(activateTabNumberShortcut(0, workspace)).toBe(true)
    })
    expect(hook.result.current.activeTab).toBeNull()
    expect(useAppStore.getState().getActiveTab(workspace)).toBeNull()
    act(() => {
      expect(activateTabNumberShortcut(1, workspace)).toBe(true)
    })
    expect(hook.result.current.activeTab?.id).toBe('tool')
    act(() => {
      expect(switchFloatingWorkspaceTab(useAppStore.getState(), 1, 'all-types')).toBe(true)
    })
    expect(hook.result.current.avatarSelected).toBe(true)
    act(() => useAppStore.getState().activateTab('note'))
    expect(hook.result.current.avatarSelected).toBe(true)
    expect(hook.result.current.activeTab?.id).toBe('note')
  })
})
