import React, { useMemo, useRef, useState } from 'react'
import { Archive, FolderInput, Kanban, Moon, Tag, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { KEEP_LIST_SELECTION_ATTRIBUTE } from '@/hooks/use-list-multi-selection'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import type { WorkspaceStatus, Worktree } from '../../../../../../shared/worktree/types'
import { getWorkspaceStatusVisualMeta } from '../../workspace-status'
import { TagsPopover } from '../../worktree-tags/TagsPopover'
import type { TagSubject } from '../../worktree-tags/use-tag-targets'
import { archiveWorktrees, setWorktreesProjectGroup, sleepWorktrees } from './bulk-worktree-actions'

type WorktreeBulkBarProps = {
  worktrees: readonly Worktree[]
  onClear: () => void
  onMoveToStatus: (worktreeIds: readonly string[], status: WorkspaceStatus) => void
}

function BulkActionTooltip({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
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
  const tagSubject = useMemo((): TagSubject => ({ kind: 'workspaces', worktrees }), [worktrees])
  if (worktrees.length < 2) {
    return null
  }
  const worktreeIds = worktrees.map((worktree) => worktree.id)
  const tagLabel = translate('auto.components.sidebar.WorktreeBulkBar.tag', 'Tag')
  const groupLabel = translate('auto.components.sidebar.WorktreeBulkBar.group', 'Group')
  const statusLabel = translate('auto.components.sidebar.WorktreeBulkBar.status', 'Status')
  const sleepLabel = translate('auto.components.sidebar.WorktreeBulkBar.sleep', 'Sleep')
  const archiveLabel = translate('auto.components.sidebar.WorktreeBulkBar.archive', 'Archive')

  return (
    <div
      role="toolbar"
      data-bulk-bar=""
      {...KEEP_LIST_SELECTION_ATTRIBUTE}
      aria-label={translate('auto.components.sidebar.WorktreeBulkBar.label', 'Bulk actions')}
      className="flex shrink-0 items-center gap-0.5 border-t border-worktree-sidebar-border bg-worktree-sidebar px-1.5 py-1.5"
    >
      <span className="mr-auto min-w-0 truncate text-[12px] font-medium tabular-nums">
        {translate('auto.components.sidebar.WorktreeBulkBar.selected', '{{count}} selected', {
          count: worktrees.length
        })}
      </span>
      <BulkActionTooltip label={tagLabel}>
        <Button
          ref={tagButtonRef}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={tagLabel}
          onClick={() => setTagsAnchor(tagButtonRef.current?.getBoundingClientRect() ?? null)}
        >
          <Tag className="size-3" aria-hidden />
        </Button>
      </BulkActionTooltip>
      <DropdownMenu>
        <BulkActionTooltip label={groupLabel}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={groupLabel}>
              <FolderInput className="size-3" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
        </BulkActionTooltip>
        <DropdownMenuContent
          align="end"
          side="top"
          className="w-48"
          {...KEEP_LIST_SELECTION_ATTRIBUTE}
        >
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
        <BulkActionTooltip label={statusLabel}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={statusLabel}>
              <Kanban className="size-3" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
        </BulkActionTooltip>
        <DropdownMenuContent
          align="end"
          side="top"
          className="w-44"
          {...KEEP_LIST_SELECTION_ATTRIBUTE}
        >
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
      <BulkActionTooltip label={sleepLabel}>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={sleepLabel}
          onClick={() => sleepWorktrees(worktrees)}
        >
          <Moon className="size-3" aria-hidden />
        </Button>
      </BulkActionTooltip>
      <BulkActionTooltip label={archiveLabel}>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={archiveLabel}
          onClick={() => void archiveWorktrees(worktrees)}
        >
          <Archive className="size-3" aria-hidden />
        </Button>
      </BulkActionTooltip>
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
        subject={tagSubject}
      />
    </div>
  )
}
