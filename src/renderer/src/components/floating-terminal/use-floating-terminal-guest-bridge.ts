import { useAppStore } from '@/store'
import { resolveBrowserWorkspaceOwner } from '@/lib/browser-workspace-source-resolution'
import type { WorkspacePaneProjection } from '../tab-group/workspace-pane-projection'
import { useEffect } from 'react'
import {
  FLOATING_WORKSPACE_GUEST_CLOSE_EVENT,
  FLOATING_WORKSPACE_GUEST_SELECT_INDEX_EVENT,
  type FloatingWorkspaceGuestCloseDetail,
  type FloatingWorkspaceGuestSelectIndexDetail
} from '@/lib/floating-workspace-guest-bridge'
import { activateTabNumberShortcut } from '@/lib/tab-number-shortcuts'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace-tab-commands'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'

export function useFloatingTerminalGuestBridge(
  open: boolean,
  projection: WorkspacePaneProjection
): void {
  useEffect(() => {
    if (!open || typeof window === 'undefined') {
      return
    }
    const handleGuestClose = (event: Event): void => {
      const detail = (event as CustomEvent<FloatingWorkspaceGuestCloseDetail>).detail
      if (detail) {
        const state = useAppStore.getState()
        const owner = resolveBrowserWorkspaceOwner(
          state,
          detail.sourceId,
          FLOATING_TERMINAL_WORKTREE_ID
        )
        const tab = owner
          ? state.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]?.find(
              (item) => item.contentType === 'browser' && item.entityId === owner.workspaceId
            )
          : null
        const group = state.groupsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]?.find(
          (item) => item.id === tab?.groupId
        )
        if (
          !tab ||
          group?.activeTabId !== tab.id ||
          !projection.visibleToolGroupIds.has(tab.groupId)
        ) {
          return
        }
        dispatchWorkspaceTabCommand({
          type: 'close',
          target: {
            kind: 'browser-source',
            sourceId: detail.sourceId,
            worktreeId: FLOATING_TERMINAL_WORKTREE_ID
          },
          floatingPanelGuestOwned: true
        })
      }
    }
    const handleGuestSelectIndex = (event: Event): void => {
      const detail = (event as CustomEvent<FloatingWorkspaceGuestSelectIndexDetail>).detail
      if (detail && projection.toolsEnabled) {
        activateTabNumberShortcut(detail.index, FLOATING_TERMINAL_WORKTREE_ID)
      }
    }
    window.addEventListener(FLOATING_WORKSPACE_GUEST_CLOSE_EVENT, handleGuestClose)
    window.addEventListener(FLOATING_WORKSPACE_GUEST_SELECT_INDEX_EVENT, handleGuestSelectIndex)
    return () => {
      window.removeEventListener(FLOATING_WORKSPACE_GUEST_CLOSE_EVENT, handleGuestClose)
      window.removeEventListener(
        FLOATING_WORKSPACE_GUEST_SELECT_INDEX_EVENT,
        handleGuestSelectIndex
      )
    }
  }, [open, projection])
}
