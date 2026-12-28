import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { useWorkspacePaneProjection } from '../tab-group/workspace-pane-projection'

/** Narrow mode only changes the visible leaf; the saved split tree remains intact. */
export function FloatingWorkspacePaneSwitcher({
  groupIds,
  focusedGroupId,
  originalGroupId,
  avatarEnabled
}: {
  groupIds: string[]
  focusedGroupId: string
  originalGroupId: string
  avatarEnabled: boolean
}): React.JSX.Element {
  const projection = useWorkspacePaneProjection(FLOATING_TERMINAL_WORKTREE_ID)
  const tabs = useAppStore((state) => state.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID])
  const groups = useAppStore((state) => state.groupsByWorktree[FLOATING_TERMINAL_WORKTREE_ID])
  return (
    <div
      className="flex h-8 shrink-0 items-center gap-1 overflow-x-auto border-t border-border bg-card px-1 scrollbar-sleek"
      aria-label={translate('components.workspace.panes', 'Workspace panes')}
      data-floating-terminal-shortcut-surface
    >
      {groupIds.map((groupId, index) => {
        const group = groups?.find((item) => item.id === groupId)
        const tab = tabs?.find((item) => item.id === group?.activeTabId)
        const label =
          avatarEnabled && groupId === originalGroupId
            ? translate('components.avatar.pane.label', 'Avatar pane')
            : (tab?.customLabel ??
              tab?.label ??
              translate('components.workspace.pane', 'Pane {{number}}', { number: index + 1 }))
        return (
          <Button
            key={groupId}
            variant={focusedGroupId === groupId ? 'secondary' : 'ghost'}
            size="xs"
            className="shrink-0 max-w-48 truncate"
            aria-pressed={focusedGroupId === groupId}
            onClick={() => {
              if (avatarEnabled && groupId === originalGroupId) {
                projection?.selectAvatar()
              } else {
                useAppStore.getState().focusGroup(FLOATING_TERMINAL_WORKTREE_ID, groupId)
              }
            }}
          >
            {label}
          </Button>
        )
      })}
    </div>
  )
}
