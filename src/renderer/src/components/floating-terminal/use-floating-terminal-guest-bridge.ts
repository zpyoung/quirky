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

export function useFloatingTerminalGuestBridge(open: boolean): void {
  useEffect(() => {
    if (!open || typeof window === 'undefined') {
      return
    }
    const handleGuestClose = (event: Event): void => {
      const detail = (event as CustomEvent<FloatingWorkspaceGuestCloseDetail>).detail
      if (detail) {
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
      if (detail) {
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
  }, [open])
}
