import { useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, List, PanelRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { IssueInspector } from './inspector'
import { matchesQuery, NewIssueButton, SearchBox, StatusIcon, statusLabel } from './issue-parts'
import type { DesignProps } from './model'
import { ISSUE_STATUSES } from '../../../plugins/issues/src/issue-types'

export function Workbench({ issues, selected, open, close, create, move, comment }: DesignProps) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const backButton = useRef<HTMLButtonElement>(null)
  const listHeading = useRef<HTMLHeadingElement>(null)
  const lastRow = useRef<HTMLButtonElement | null>(null)
  const visible = issues.filter(
    (issue) => (status === 'all' || issue.status === status) && matchesQuery(issue, query)
  )
  const filtered = status !== 'all' || query.trim() !== ''

  return (
    <>
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid size-7 shrink-0 place-items-center rounded-md bg-secondary text-secondary-foreground">
            <List aria-hidden="true" className="size-4" />
          </span>
          <span className="text-sm text-muted-foreground">Quirky</span>
          <ChevronRight aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
          <h1 className="text-sm font-semibold">Issues</h1>
        </div>
        <NewIssueButton onClick={create} />
      </header>

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Issue navigator"
          className={cn(
            'min-w-0 flex-col bg-sidebar text-sidebar-foreground md:flex md:w-[32%] md:min-w-64 md:max-w-96 md:shrink-0 md:border-r md:border-sidebar-border',
            selected ? 'hidden' : 'flex flex-1 md:flex-none'
          )}
        >
          <div className="shrink-0 space-y-3 border-b border-sidebar-border p-3 sm:p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 ref={listHeading} tabIndex={-1} className="text-sm font-semibold outline-none">
                Issue list
              </h2>
              <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
                {visible.length} {visible.length === 1 ? 'issue' : 'issues'}
              </span>
            </div>
            <SearchBox value={query} onChange={setQuery} />
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger
                aria-label="Filter by status"
                data-testid="workbench-status-filter"
                size="sm"
                className="w-full"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value="all">All statuses</SelectItem>
                {ISSUE_STATUSES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {statusLabel(value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
            {visible.length ? (
              <ul className="space-y-0.5 p-2">
                {visible.map((issue) => {
                  const current = selected?.issue.id === issue.id
                  return (
                    <li key={issue.id}>
                      <button
                        type="button"
                        id={`workbench-${issue.id}`}
                        data-testid={`workbench-${issue.id}`}
                        aria-current={current ? 'true' : undefined}
                        data-current={current ? 'true' : undefined}
                        onClick={(event) => {
                          lastRow.current = event.currentTarget
                          open(issue.id)
                          requestAnimationFrame(() => backButton.current?.focus())
                        }}
                        className={cn(
                          'flex w-full items-start gap-2.5 rounded-md border-l-2 border-transparent px-2.5 py-2.5 text-left hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset focus-visible:outline-none',
                          current &&
                            'border-l-sidebar-primary bg-sidebar-accent text-sidebar-accent-foreground'
                        )}
                      >
                        <StatusIcon status={issue.status} className="mt-0.5 shrink-0" />
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-x-2 text-xs leading-4 text-muted-foreground">
                            <span className="font-mono">{issue.id}</span>
                            <span>{statusLabel(issue.status)}</span>
                          </span>
                          <span className="mt-1 block text-sm leading-snug font-medium break-words">
                            {issue.title}
                          </span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <div className="space-y-2 p-5 text-center text-sm text-muted-foreground">
                <p>{filtered ? 'No matching issues' : 'No issues yet'}</p>
                {filtered && (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="workbench-clear-filters"
                    onClick={() => {
                      setQuery('')
                      setStatus('all')
                    }}
                  >
                    Clear filters
                  </Button>
                )}
              </div>
            )}
          </div>
        </nav>

        <section
          aria-label="Issue inspector"
          className={cn('min-w-0 flex-1 flex-col', selected ? 'flex' : 'hidden md:flex')}
        >
          {selected ? (
            <>
              <div className="shrink-0 border-b border-border px-3 py-2 md:hidden">
                <Button
                  ref={backButton}
                  size="sm"
                  variant="ghost"
                  data-testid="workbench-back"
                  onClick={() => {
                    close()
                    requestAnimationFrame(() =>
                      (lastRow.current?.isConnected
                        ? lastRow.current
                        : listHeading.current
                      )?.focus()
                    )
                  }}
                >
                  <ArrowLeft aria-hidden="true" /> Issue list
                </Button>
              </div>
              <div
                key={selected.issue.id}
                className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto"
              >
                <div className="mx-auto max-w-3xl">
                  <IssueInspector detail={selected} move={move} comment={comment} />
                </div>
              </div>
            </>
          ) : (
            <div className="m-auto flex flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
              <PanelRight aria-hidden="true" className="size-7" />
              <p>Select an issue to view its details</p>
            </div>
          )}
        </section>
      </div>
    </>
  )
}
