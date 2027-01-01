import { focusFloatingAvatarPane } from './floating-avatar-focus'
import { removeGroupLayoutLeaf } from '../../../../shared/workspace-layout/tab-group-layout-tree'
import { collectTabGroupLayoutGroupIds } from '../../../../shared/workspace-layout/tab-group-moves'
import { useLayoutEffect, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { toVisibleTabType, type TabGroupLayoutNode } from '../../../../shared/tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { workspaceRootGroupId } from '../../../../shared/workspace-layout/workspace-layout-minted-ids'
import {
  useAvatarWorkspaceEnabled,
  useAvatarWorkspaceFocusRequest
} from '@/components/avatar/avatar-workspace'
import { selectFloatingVisibleTabCount } from '@/store/floating-workspace-panel-selector'
import {
  resolveFloatingWorkspaceSurfaceModel,
  type FloatingWorkspaceSurfaceModel
} from './floating-workspace-surface-model'
import {
  selectFloatingAvatar,
  useFloatingAvatarSelection
} from './floating-workspace-avatar-selection'
import { floatingLayoutFits } from './floating-workspace-layout-projection'
import type { WorkspacePaneProjection } from '../tab-group/workspace-pane-projection'

const worktreeId = FLOATING_TERMINAL_WORKTREE_ID
let consumedFocusRequest = 0

/** Panel-level selection is a projection: persisted tool selection remains untouched under chat. */
export function useFloatingWorkspaceChromeModel(width: number, height: number) {
  const avatarEnabled = useAvatarWorkspaceEnabled()
  const focusRequest = useAvatarWorkspaceFocusRequest()
  const selection = useFloatingAvatarSelection()
  const storedSurface = useAppStore(useShallow(resolveFloatingWorkspaceSurfaceModel))
  const { originalGroupId, toolCount, toolsEnabled, focusedGroupId, activeTool, originalHasTool } =
    useAppStore(
      useShallow((state) => {
        const groups = state.groupsByWorktree[worktreeId] ?? []
        const originalGroupId = groups[0]?.id ?? workspaceRootGroupId(worktreeId)
        const focusedGroupId =
          storedSurface.kind === 'workspace' ? storedSurface.focusedGroupId : originalGroupId
        const group = groups.find((item) => item.id === focusedGroupId)
        return {
          originalGroupId,
          originalHasTool: groups[0]?.activeTabId != null,
          focusedGroupId,
          toolCount: selectFloatingVisibleTabCount(state),
          toolsEnabled: state.settings?.floatingTerminalEnabled === true,
          activeTool:
            state.unifiedTabsByWorktree[worktreeId]?.find(
              (item) => item.groupId === focusedGroupId && item.id === group?.activeTabId
            ) ?? null
        }
      })
    )
  const avatarSelected =
    avatarEnabled &&
    (!toolsEnabled ||
      toolCount === 0 ||
      !originalHasTool ||
      focusRequest > consumedFocusRequest ||
      (selection.selected ?? false))

  useLayoutEffect(() => {
    useFloatingAvatarSelection.setState({
      enabled: avatarEnabled,
      toolsEnabled,
      originalGroupId,
      ...(selection.selected === null ? { selected: toolCount === 0 } : {})
    })
    if (avatarEnabled) {
      useAppStore.getState().ensureWorktreeRootGroup(worktreeId)
    }
  }, [avatarEnabled, toolsEnabled, originalGroupId, toolCount, selection.selected])

  useLayoutEffect(() => {
    if (!avatarEnabled || focusRequest <= consumedFocusRequest) {
      return
    }
    consumedFocusRequest = focusRequest
    selectFloatingAvatar()
    useAppStore.getState().focusGroup(worktreeId, originalGroupId)
    const frame = requestAnimationFrame(focusFloatingAvatarPane)
    return () => cancelAnimationFrame(frame)
  }, [avatarEnabled, focusRequest, originalGroupId])

  useLayoutEffect(
    () =>
      useAppStore.subscribe((state, previous) => {
        const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
        const priorTabs = previous.unifiedTabsByWorktree[worktreeId] ?? []
        const original = state.groupsByWorktree[worktreeId]?.find(
          (group) => group.id === originalGroupId
        )
        const priorOriginal = previous.groupsByWorktree[worktreeId]?.find(
          (group) => group.id === originalGroupId
        )
        // Creation/guest activation can select without calling activateTab. Closing a tool must not
        // expose another tool underneath chat; only a newly selected or newly created tool leaves it.
        if (
          original?.activeTabId &&
          ((original.activeTabId !== priorOriginal?.activeTabId &&
            priorTabs.some((tab) => tab.id === priorOriginal?.activeTabId) &&
            tabs.some((tab) => tab.id === priorOriginal?.activeTabId)) ||
            tabs.some(
              (tab) =>
                tab.id === original.activeTabId && !priorTabs.some((prior) => prior.id === tab.id)
            ))
        ) {
          useFloatingAvatarSelection.setState({ selected: false })
        }
        if (tabs.length === 0 && priorTabs.length > 0 && avatarEnabled) {
          selectFloatingAvatar()
          state.focusGroup(worktreeId, originalGroupId)
          requestAnimationFrame(focusFloatingAvatarPane)
        }
      }),
    [avatarEnabled, originalGroupId]
  )

  useLayoutEffect(() => {
    if (avatarEnabled || !toolsEnabled || originalHasTool || focusedGroupId !== originalGroupId) {
      return
    }
    const nextGroup = useAppStore
      .getState()
      .groupsByWorktree[worktreeId]?.find(
        (group) => group.id !== originalGroupId && group.activeTabId !== null
      )
    if (nextGroup) {
      useAppStore.getState().focusGroup(worktreeId, nextGroup.id)
    }
  }, [avatarEnabled, toolsEnabled, originalHasTool, focusedGroupId, originalGroupId])

  const selectAvatar = (): void => {
    selectFloatingAvatar()
    useAppStore.getState().focusGroup(worktreeId, originalGroupId)
    requestAnimationFrame(focusFloatingAvatarPane)
  }
  const toolsOnlyLayout =
    !avatarEnabled && !originalHasTool && storedSurface.kind === 'workspace'
      ? removeGroupLayoutLeaf(storedSurface.layout, originalGroupId)
      : null
  const surface: FloatingWorkspaceSurfaceModel =
    avatarEnabled && (!toolsEnabled || storedSurface.kind === 'empty')
      ? {
          kind: 'workspace',
          layout: { type: 'leaf', groupId: originalGroupId },
          focusedGroupId: originalGroupId
        }
      : toolsOnlyLayout && storedSurface.kind === 'workspace'
        ? { ...storedSurface, layout: toolsOnlyLayout }
        : storedSurface
  const groupIds =
    surface.kind === 'workspace' ? [...collectTabGroupLayoutGroupIds(surface.layout)] : []
  const narrow =
    surface.kind === 'workspace' &&
    surface.layout.type === 'split' &&
    !floatingLayoutFits(surface.layout, width, height)
  const visibleFocusedGroupId =
    avatarEnabled && (!toolsEnabled || toolCount === 0 || focusRequest > consumedFocusRequest)
      ? originalGroupId
      : groupIds.includes(focusedGroupId)
        ? focusedGroupId
        : (groupIds[0] ?? originalGroupId)
  const visibleLayout: TabGroupLayoutNode | null =
    surface.kind === 'workspace' && narrow
      ? { type: 'leaf', groupId: visibleFocusedGroupId }
      : surface.kind === 'workspace'
        ? surface.layout
        : null
  const visibleGroupKey = [...collectTabGroupLayoutGroupIds(visibleLayout)].join('\0')
  const paneProjection = useMemo<WorkspacePaneProjection>(
    () => ({
      worktreeId,
      avatarGroupId: avatarEnabled ? originalGroupId : null,
      avatarSelected,
      toolsEnabled,
      visibleToolGroupIds: new Set(
        toolsEnabled
          ? visibleGroupKey
              .split('\0')
              .filter((id) => id && !(avatarSelected && id === originalGroupId))
          : []
      ),
      selectAvatar: () => {
        selectFloatingAvatar()
        useAppStore.getState().focusGroup(worktreeId, originalGroupId)
        requestAnimationFrame(focusFloatingAvatarPane)
      }
    }),
    [avatarEnabled, avatarSelected, originalGroupId, toolsEnabled, visibleGroupKey]
  )
  const activeTab =
    toolsEnabled && !(avatarSelected && visibleFocusedGroupId === originalGroupId)
      ? activeTool
      : null
  return {
    surface,
    visibleLayout,
    paneProjection,
    avatarEnabled,
    avatarSelected,
    toolsEnabled,
    selectAvatar,
    narrow,
    groupIds,
    originalGroupId,
    focusedGroupId: visibleFocusedGroupId,
    activeTab,
    activeTerminalId: activeTab?.contentType === 'terminal' ? activeTab.entityId : null,
    activeTabType: activeTab ? toVisibleTabType(activeTab.contentType) : null,
    hasVisibleFloatingTabs: surface.kind === 'workspace'
  }
}

export type FloatingWorkspaceChromeModel = ReturnType<typeof useFloatingWorkspaceChromeModel>
