import { useMemo, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type {
  IssueCancelReason,
  IssueRecord,
  IssueStatus
} from '../../../../shared/issues/issue-types'
import type { IssueFieldPatch } from '@/store/slices/issues'
import {
  formatIssueAge,
  ISSUE_STATUS_ORDER,
  IssuePriorityIcon,
  IssueStatusIcon,
  issueActorLabel,
  issueStatusLabel
} from './issue-display'
import { IssueCancelReasonItems } from './IssueCancelReasonItems'
import { useIssueBoardPointerDrag } from './use-issue-board-pointer-drag'

const CLOSED_COLUMN_CARD_LIMIT = 10

type IssueBoardProps = {
  issues: readonly IssueRecord[]
  selectedId: string | null
  readOnly: boolean
  onSelect: (issue: IssueRecord) => void
  onOpenTriage: () => void
  onMove: (issue: IssueRecord, patch: IssueFieldPatch) => void
}

function BoardCard({
  issue,
  selected,
  dragging,
  onSelect
}: {
  issue: IssueRecord
  selected: boolean
  dragging: boolean
  onSelect: (issue: IssueRecord) => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      data-issue-board-card={issue.id}
      onClick={() => onSelect(issue)}
      className={cn(
        'flex w-full flex-col gap-1 rounded-md border border-border bg-card p-2 text-left text-[13px] text-card-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring',
        selected && 'bg-accent',
        dragging && 'opacity-40'
      )}
    >
      <span className="flex items-center gap-2">
        <IssuePriorityIcon priority={issue.priority} />
        <span className="font-mono text-xs text-muted-foreground">{issue.id}</span>
      </span>
      <span className="line-clamp-2">{issue.title}</span>
      <span className="text-xs text-muted-foreground">
        {issueActorLabel(issue.filedBy)} · {formatIssueAge(issue.createdAt)}
      </span>
    </button>
  )
}

/** The same issues as columns per status; dragging a card to another column changes its status. */
export function IssueBoard({
  issues,
  selectedId,
  readOnly,
  onSelect,
  onOpenTriage,
  onMove
}: IssueBoardProps): React.JSX.Element {
  const boardRef = useRef<HTMLDivElement>(null)
  const [pendingCancel, setPendingCancel] = useState<{
    issue: IssueRecord
    x: number
    y: number
  } | null>(null)
  const byStatus = useMemo(() => {
    const columns = new Map<IssueStatus, IssueRecord[]>(
      ISSUE_STATUS_ORDER.map((status) => [status, []])
    )
    for (const issue of issues) {
      columns.get(issue.status)?.push(issue)
    }
    return columns
  }, [issues])

  const { draggingIssueId, dropStatus, onBoardPointerDownCapture } = useIssueBoardPointerDrag({
    enabled: !readOnly,
    onDrop: ({ issueId, status, x, y }) => {
      const issue = issues.find((candidate) => candidate.id === issueId)
      if (!issue || issue.status === status || status === 'triage') {
        return
      }
      if (status === 'canceled') {
        setPendingCancel({ issue, x, y })
        return
      }
      onMove(issue, { status })
    }
  })

  const cancelWithReason = (reason: IssueCancelReason): void => {
    if (pendingCancel) {
      onMove(pendingCancel.issue, { status: 'canceled', cancelReason: reason })
    }
    setPendingCancel(null)
  }

  return (
    <div
      ref={boardRef}
      onPointerDownCapture={onBoardPointerDownCapture}
      className="flex h-full min-h-0 gap-3 overflow-x-auto p-3"
    >
      {ISSUE_STATUS_ORDER.map((status) => {
        const items = byStatus.get(status) ?? []
        const closed = status === 'done' || status === 'canceled'
        const shown = closed ? items.slice(0, CLOSED_COLUMN_CARD_LIMIT) : items
        return (
          <section
            key={status}
            data-issue-board-column={status}
            aria-label={issueStatusLabel(status)}
            className={cn(
              'flex w-64 shrink-0 flex-col gap-2 rounded-md border border-border bg-muted/40 p-2',
              dropStatus === status && draggingIssueId !== null && 'border-ring bg-accent/60'
            )}
          >
            <header className="flex items-center gap-2 px-1 text-xs font-medium text-muted-foreground">
              <IssueStatusIcon status={status} />
              <span className="text-foreground">{issueStatusLabel(status)}</span>
              {status === 'triage' ? null : <span>{items.length}</span>}
            </header>
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto scrollbar-sleek">
              {status === 'triage' ? (
                items.length > 0 ? (
                  <button
                    type="button"
                    onClick={onOpenTriage}
                    className="flex flex-col gap-0.5 rounded-md border border-border bg-card p-2 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <span className="font-medium">
                      {translate('issues.board.triageWaiting', '{{count}} waiting', {
                        count: items.length
                      })}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {translate('issues.board.openInbox', 'Open the inbox')}
                    </span>
                  </button>
                ) : null
              ) : (
                shown.map((issue) => (
                  <BoardCard
                    key={issue.uid}
                    issue={issue}
                    selected={issue.id === selectedId}
                    dragging={draggingIssueId === issue.id}
                    onSelect={onSelect}
                  />
                ))
              )}
              {closed && items.length > shown.length ? (
                <span className="px-1 text-xs text-muted-foreground">
                  {translate('issues.board.moreClosed', '+{{count}} more', {
                    count: items.length - shown.length
                  })}
                </span>
              ) : null}
            </div>
          </section>
        )
      })}
      <DropdownMenu
        open={pendingCancel !== null}
        onOpenChange={(open) => !open && setPendingCancel(null)}
      >
        <DropdownMenuTrigger asChild>
          <span
            aria-hidden="true"
            className="pointer-events-none fixed size-0"
            style={{ left: pendingCancel?.x ?? 0, top: pendingCancel?.y ?? 0 }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="bottom">
          <DropdownMenuLabel>
            {translate('issues.board.cancelReason', 'Why cancel this issue?')}
          </DropdownMenuLabel>
          <IssueCancelReasonItems onPick={cancelWithReason} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
