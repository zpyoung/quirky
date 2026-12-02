import React, { useRef, useState } from 'react'
import { Archive, FolderInput, Kanban, Moon, Tag, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import type { WorkspaceStatus, Worktree } from '../../../../../../shared/worktree/types'
import { getWorkspaceStatusVisualMeta } from '../../workspace-status'
import { TagsPopover } from '../../worktree-tags/TagsPopover'
import { archiveWorktrees, setWorktreesProjectGroup, sleepWorktrees } from './bulk-worktree-actions'

type WorktreeBulkBarProps = {
  worktrees: readonly Worktree[]
  onClear: () => void
  onMoveToStatus: (worktreeIds: readonly string[], status: WorkspaceStatus) => void
}

/** Acts on two or more selected cards at once; one card keeps the card menu. */
export function WorktreeBulkBar({
  worktrees,
  onClear,
  onMoveToStatus
}: WorktreeBulkBarProps): React.JSX.Element | null {
  const projectGroups = useAppStore((state) => state.projectGroups)
  const workspaceStatuses = useAppStore((state) => state.workspaceStatuses)
  const tagButtonRef = useRef<HTMLButtonElement>(null)
  const [tagsAnchor, setTagsAnchor] = useState<DOMRect | null>(null)
  if (worktrees.length < 2) {
    return null
  }
  const worktreeIds = worktrees.map((worktree) => worktree.id)

  return (
    <div
      role="toolbar"
      data-bulk-bar=""
      aria-label={translate('auto.components.sidebar.WorktreeBulkBar.label', 'Bulk actions')}
      className="flex shrink-0 flex-wrap items-center gap-1 border-t border-worktree-sidebar-border bg-worktree-sidebar px-2 py-1.5"
    >
      <span className="mr-auto text-[12px] font-medium tabular-nums">
        {translate('auto.components.sidebar.WorktreeBulkBar.selected', '{{count}} selected', {
          count: worktrees.length
        })}
      </span>
      <Button
        ref={tagButtonRef}
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => setTagsAnchor(tagButtonRef.current?.getBoundingClientRect() ?? null)}
      >
        <Tag className="size-3" aria-hidden />
        {translate('auto.components.sidebar.WorktreeBulkBar.tag', 'Tag')}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="xs">
            <FolderInput className="size-3" aria-hidden />
            {translate('auto.components.sidebar.WorktreeBulkBar.group', 'Group')}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" className="w-48">
          {projectGroups.map((group) => (
            <DropdownMenuItem
              key={group.id}
              onSelect={() => void setWorktreesProjectGroup(worktrees, group.id)}
            >
              <span className="max-w-40 truncate">{group.name}</span>
            </DropdownMenuItem>
          ))}
          {projectGroups.length > 0 ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem onSelect={() => void setWorktreesProjectGroup(worktrees, null)}>
            {translate(
              'auto.components.sidebar.WorktreeBulkBar.removeFromGroup',
              'Remove from group'
            )}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="xs">
            <Kanban className="size-3" aria-hidden />
            {translate('auto.components.sidebar.WorktreeBulkBar.status', 'Status')}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" className="w-44">
          {workspaceStatuses.map((status) => {
            const meta = getWorkspaceStatusVisualMeta(status)
            return (
              <DropdownMenuItem
                key={status.id}
                onSelect={() => onMoveToStatus(worktreeIds, status.id)}
              >
                <meta.icon className={cn('size-3.5', meta.tone)} />
                {status.label}
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button type="button" variant="ghost" size="xs" onClick={() => sleepWorktrees(worktrees)}>
        <Moon className="size-3" aria-hidden />
        {translate('auto.components.sidebar.WorktreeBulkBar.sleep', 'Sleep')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => void archiveWorktrees(worktrees)}
      >
        <Archive className="size-3" aria-hidden />
        {translate('auto.components.sidebar.WorktreeBulkBar.archive', 'Archive')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={translate('auto.components.sidebar.WorktreeBulkBar.clear', 'Clear selection')}
        onClick={onClear}
      >
        <X className="size-3.5" aria-hidden />
      </Button>
      <TagsPopover
        open={tagsAnchor !== null}
        onOpenChange={(open) => {
          if (!open) {
            setTagsAnchor(null)
          }
        }}
        anchorRect={tagsAnchor}
        worktrees={worktrees}
      />
    </div>
  )
}
