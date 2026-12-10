import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { toVisibleTabType } from '../../../../shared/tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { resolveFloatingWorkspaceSurfaceModel } from './floating-workspace-surface-model'

/** Selection for panel-level controls; each group owns its own strip model. */
export function useFloatingWorkspaceChromeModel() {
  const surface = useAppStore(useShallow(resolveFloatingWorkspaceSurfaceModel))
  const activeTab = useAppStore((state) => {
    if (surface.kind !== 'workspace') {
      return null
    }
    const group = state.groupsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]?.find(
      (item) => item.id === surface.focusedGroupId
    )
    if (!group?.activeTabId) {
      return null
    }
    return (
      state.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]?.find(
        (item) => item.groupId === group.id && item.id === group.activeTabId
      ) ?? null
    )
  })

  const activeTerminalId = activeTab?.contentType === 'terminal' ? activeTab.entityId : null
  const activeTabType = activeTab ? toVisibleTabType(activeTab.contentType) : null

  return {
    surface,
    activeTab,
    activeTerminalId,
    activeTabType,
    hasVisibleFloatingTabs: surface.kind === 'workspace'
  }
}

export type FloatingWorkspaceChromeModel = ReturnType<typeof useFloatingWorkspaceChromeModel>
