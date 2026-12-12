import React from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { Archive, GripVertical, MoreHorizontal } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { WorkflowSummary } from '../../../../../shared/issues/workflows/workflow-run-types'
import { WORKFLOW_BADGE_WARNING_CLASS } from './workflow-run-text'

type WorkflowRowProps = {
  workflow: WorkflowSummary
  disabled: boolean
  onOpen: (slug: string) => void
  onOpenReview: (slug: string) => void
  onToggle: (slug: string, enabled: boolean) => void
  onArchive: (workflow: WorkflowSummary) => void
}

/** One workflow in the list: drag handle, switch, name and trigger, approval, cap and status badges. */
export function WorkflowRow({
  workflow,
  disabled,
  onOpen,
  onOpenReview,
  onToggle,
  onArchive
}: WorkflowRowProps): React.JSX.Element {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: workflow.slug
  })
  const style: React.CSSProperties = {
    transform: transform
      ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)`
      : undefined,
    transition
  }
  const showToggleName = translate('issues.workflows.row.toggle', 'Turn {{name}} on or off', {
    name: workflow.name
  })
  return (
    <li
      ref={setNodeRef}
      style={style}
      data-slot="workflow-row"
      data-workflow={workflow.slug}
      data-dragging={isDragging ? 'true' : undefined}
      className={cn(
        'flex items-center gap-2 border-b border-border bg-background px-3 py-2 text-[13px]',
        isDragging && 'relative z-10 shadow-floating'
      )}
    >
      <button
        type="button"
        disabled={disabled}
        aria-label={translate('issues.workflows.row.reorder', 'Reorder {{name}}', {
          name: workflow.name
        })}
        className="flex size-6 shrink-0 cursor-grab items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-50"
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-4" />
      </button>
      <span className="w-4 shrink-0 text-center text-xs tabular-nums text-muted-foreground">
        {workflow.position}
      </span>
      <Switch
        checked={workflow.enabled}
        disabled={disabled}
        aria-label={showToggleName}
        onCheckedChange={(enabled) => onToggle(workflow.slug, enabled)}
      />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={() => onOpen(workflow.slug)}
          className={cn(
            'block max-w-full truncate rounded-sm text-left font-semibold outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50',
            !workflow.enabled && 'text-muted-foreground'
          )}
        >
          {workflow.name}
        </button>
        <div className="truncate text-xs text-muted-foreground">{workflow.triggerSummary}</div>
      </div>
      {workflow.claimsIssue ? null : (
        <Badge variant="outline">{translate('issues.workflows.row.alsoRuns', 'Also runs')}</Badge>
      )}
      <Badge variant="secondary">
        {workflow.approval === 'auto'
          ? translate('issues.workflows.row.auto', 'Starts automatically')
          : translate('issues.workflows.row.ask', 'Asks first')}
      </Badge>
      <Badge variant="outline">
        {translate('issues.workflows.row.cap', '{{active}} of {{max}} active', {
          active: workflow.active,
          max: workflow.maxActive
        })}
      </Badge>
      {workflow.pausedReason === 'failures' ? (
        <Badge variant="outline" className="border-destructive/50 text-destructive">
          {translate('issues.workflows.row.pausedFailures', 'Paused after 3 failures')}
        </Badge>
      ) : null}
      {workflow.fileState === 'invalid' ? (
        <Badge variant="outline" className={WORKFLOW_BADGE_WARNING_CLASS}>
          {translate('issues.workflows.row.fileInvalid', 'File has problems')}
        </Badge>
      ) : null}
      {workflow.proposedRev !== null ? (
        <button
          type="button"
          data-slot="workflow-review-badge"
          onClick={() => onOpenReview(workflow.slug)}
          className={cn(
            'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            WORKFLOW_BADGE_WARNING_CLASS
          )}
        >
          {translate('issues.workflows.row.review', 'Change waiting for your review')}
        </button>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            aria-label={translate('issues.workflows.row.menu', 'More actions for {{name}}', {
              name: workflow.name
            })}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onArchive(workflow)}>
            <Archive />
            {translate('issues.workflows.row.archive', 'Archive')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}
