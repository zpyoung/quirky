import { cn } from '@/lib/utils'
import type { IssueRecord } from '../../../../shared/issues/issue-types'
import {
  formatIssueAge,
  IssueKindIcon,
  IssueLabelChip,
  IssuePriorityIcon,
  issueActorLabel
} from './issue-display'
import { IssueLiveMarker } from './IssueLiveMarker'

const MAX_VISIBLE_LABELS = 2

type IssueRowProps = {
  issue: IssueRecord
  selected?: boolean
  /** Priority, id and title only, for the right-sidebar panel. */
  compact?: boolean
  onSelect: (issue: IssueRecord) => void
}

export function IssueRow({
  issue,
  selected = false,
  compact = false,
  onSelect
}: IssueRowProps): React.JSX.Element {
  return (
    <button
      type="button"
      data-issue-id={issue.id}
      data-current={selected ? 'true' : undefined}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(issue)}
      className={cn(
        'flex w-full items-center gap-2 px-3 text-left text-[13px] outline-none transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring',
        compact ? 'h-7' : 'h-8',
        selected && 'bg-accent'
      )}
    >
      <IssuePriorityIcon priority={issue.priority} />
      <span className="w-14 shrink-0 font-mono text-xs text-muted-foreground">{issue.id}</span>
      {compact ? null : <IssueKindIcon kind={issue.kind} />}
      <span className="min-w-0 flex-1 truncate text-foreground">{issue.title}</span>
      {compact ? null : (
        <>
          {issue.labels.slice(0, MAX_VISIBLE_LABELS).map((label) => (
            <IssueLabelChip key={label.name} name={label.name} color={label.color} />
          ))}
          <IssueLiveMarker issue={issue} />
          <span className="w-24 shrink-0 truncate text-right text-xs text-muted-foreground">
            {issueActorLabel(issue.filedBy)} · {formatIssueAge(issue.createdAt)}
          </span>
        </>
      )}
    </button>
  )
}
