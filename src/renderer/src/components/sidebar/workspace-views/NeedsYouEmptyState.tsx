import React from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { ALL_WORKSPACE_VIEW_ID } from '../../../../../shared/workspace-view/workspace-view-ui'
import { switchWorkspaceView } from './workspace-view-actions'

/** Folder workspaces are Needs-you members too, so both counts must be zero. */
export function isNeedsYouViewEmpty(
  visibleWorktreeCount: number,
  visibleFolderCount: number
): boolean {
  return visibleWorktreeCount === 0 && visibleFolderCount === 0
}

/** The Needs you view with nothing in it: a plain note and the way back to every worktree. */
export function NeedsYouEmptyState(): React.JSX.Element {
  return (
    <div
      data-worktree-sidebar-container
      data-contextual-tour-target="workspace-list"
      data-needs-you-empty=""
      className="relative min-h-0 flex-1"
    >
      <div className="flex flex-col items-center gap-2 px-4 py-6 text-center text-[11px] text-muted-foreground">
        <span>
          {translate('auto.components.sidebar.NeedsYouEmptyState.nothing', 'Nothing needs attention')}
        </span>
        <Button
          variant="secondary"
          size="xs"
          onClick={() => switchWorkspaceView(ALL_WORKSPACE_VIEW_ID)}
        >
          {translate('auto.components.sidebar.NeedsYouEmptyState.showAll', 'Show all worktrees')}
        </Button>
      </div>
    </div>
  )
}
