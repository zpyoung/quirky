import { useCallback, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { IssueRecord, IssueStatus } from '../../../../shared/issues/issue-types'
import { IssueStatusIcon, ISSUE_LIST_GROUP_ORDER, issueStatusLabel } from './issue-display'
import { IssueRow } from './IssueRow'

const DEFAULT_COLLAPSED: ReadonlySet<IssueStatus> = new Set<IssueStatus>(['done', 'canceled'])

type IssueListProps = {
  issues: readonly IssueRecord[]
  selectedId: string | null
  onSelect: (issue: IssueRecord) => void
}

/** Issues grouped by status in collapsible sections, with arrow-key movement between rows. */
export function IssueList({ issues, selectedId, onSelect }: IssueListProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const [collapsed, setCollapsed] = useState<ReadonlySet<IssueStatus>>(DEFAULT_COLLAPSED)
  const groups = useMemo(
    () =>
      ISSUE_LIST_GROUP_ORDER.map((status) => ({
        status,
        items: issues.filter((issue) => issue.status === status)
      })).filter((group) => group.items.length > 0),
    [issues]
  )
  const visibleIssues = useMemo(
    () => groups.filter((group) => !collapsed.has(group.status)).flatMap((group) => group.items),
    [groups, collapsed]
  )

  const toggleGroup = useCallback((status: IssueStatus, open: boolean) => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (open) {
        next.delete(status)
      } else {
        next.add(status)
      }
      return next
    })
  }, [])

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
        return
      }
      const focusedId =
        document.activeElement?.closest('[data-issue-id]')?.getAttribute('data-issue-id') ??
        selectedId
      const index = visibleIssues.findIndex((issue) => issue.id === focusedId)
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const next = visibleIssues[Math.min(visibleIssues.length - 1, Math.max(0, index + delta))]
      if (!next) {
        return
      }
      event.preventDefault()
      onSelect(next)
      requestAnimationFrame(() => {
        containerRef.current
          ?.querySelector<HTMLElement>(`[data-issue-id="${CSS.escape(next.id)}"]`)
          ?.focus()
      })
    },
    [onSelect, selectedId, visibleIssues]
  )

  return (
    <div ref={containerRef} onKeyDown={handleKeyDown} className="flex flex-col pb-4">
      {groups.map((group) => (
        <Collapsible
          key={group.status}
          open={!collapsed.has(group.status)}
          onOpenChange={(open) => toggleGroup(group.status, open)}
        >
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex h-8 w-full items-center gap-2 border-b border-border bg-background px-3 text-left text-xs font-medium text-muted-foreground outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {collapsed.has(group.status) ? (
                <ChevronRight className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
              <IssueStatusIcon status={group.status} />
              <span className="text-foreground">{issueStatusLabel(group.status)}</span>
              <span>{group.items.length}</span>
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            {group.items.map((issue) => (
              <IssueRow
                key={issue.uid}
                issue={issue}
                selected={issue.id === selectedId}
                onSelect={onSelect}
              />
            ))}
          </CollapsibleContent>
        </Collapsible>
      ))}
    </div>
  )
}
