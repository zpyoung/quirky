import React from 'react'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { attentionViewName } from './WorkspaceViewTabs'
import type { WindowWorkspaceView } from './workspace-view-state'

/** Names the view filtering the board, whose tab strip is hidden while the sidebar lists agents. */
export function WorkspaceBoardViewBadge({
  view
}: {
  view: WindowWorkspaceView
}): React.JSX.Element | null {
  const savedName = useAppStore(
    (s) => s.savedWorkspaceViews.find((saved) => saved.id === view.viewId)?.name
  )
  const name = view.kind === 'needs-you' ? attentionViewName() : savedName
  if (view.kind === 'all' || !name) {
    return null
  }
  return (
    <Badge
      variant="outline"
      className="min-w-0 max-w-48 shrink border-worktree-sidebar-border text-3xs text-muted-foreground"
      data-workspace-board-view={view.viewId}
    >
      <span className="truncate">
        {translate('auto.components.sidebar.WorkspaceBoardViewBadge.view', 'View: {{name}}', {
          name
        })}
      </span>
      {view.isChanged ? (
        <span
          role="img"
          aria-label={translate(
            'auto.components.sidebar.WorkspaceViewTabs.unsavedChanges',
            'Unsaved changes'
          )}
          className="size-1.5 shrink-0 rounded-full bg-primary"
        />
      ) : null}
    </Badge>
  )
}
