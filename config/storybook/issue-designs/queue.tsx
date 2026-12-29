import { useState, type KeyboardEvent } from 'react'
import { ChevronDown, ChevronRight, Inbox, ListFilter, ListTodo } from 'lucide-react'
import { ShortcutKeyCombo } from '@/components/ShortcutKeyCombo'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { IssueInspector } from './inspector'
import { cn } from '@/lib/utils'
import {
  LabelChip,
  MoveMenu,
  NewIssueButton,
  PriorityIcon,
  SearchBox,
  StatusIcon,
  matchesQuery,
  statusLabel
} from './issue-parts'
import type { DesignProps, IssueStatus } from './model'
import { isIssueClosed } from '../../../plugins/issues/src/issue-types'

const filters = ['Open', 'All', 'Closed'] as const
const statuses: IssueStatus[] = ['in_progress', 'todo', 'triage', 'backlog', 'done', 'canceled']
const columns =
  'grid grid-cols-[1.125rem_3rem_minmax(0,1fr)] items-center gap-2 sm:grid-cols-[1.25rem_3.5rem_minmax(0,1fr)_8rem] sm:gap-3'

export function Queue({ issues, selected, open, close, create, move, comment }: DesignProps) {
  const [filter, setFilter] = useState<(typeof filters)[number]>('Open')
  const [query, setQuery] = useState('')
  const [grouped, setGrouped] = useState(true)
  const [collapsed, setCollapsed] = useState<Partial<Record<IssueStatus, boolean>>>({})
  const [cursor, setCursor] = useState<string>()
  const counts = { Open: 0, All: issues.length, Closed: 0 }
  const results = issues.filter((issue) => {
    const scope = isIssueClosed(issue.status) ? 'Closed' : 'Open'
    counts[scope]++
    return (filter === 'All' || filter === scope) && matchesQuery(issue, query)
  })
  const groups = grouped
    ? statuses.map((status) => ({
        status,
        rows: results.filter((issue) => issue.status === status)
      }))
    : [{ status: null, rows: results }]
  const visible = groups.flatMap(({ status, rows }) => (status && collapsed[status] ? [] : rows))
  const active = visible.some((issue) => issue.id === cursor) ? cursor : visible[0]?.id

  function navigate(event: KeyboardEvent<HTMLElement>) {
    const next = event.key === 'j' || event.key === 'ArrowDown'
    if (
      (!next && event.key !== 'k' && event.key !== 'ArrowUp') ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !visible.length
    ) {
      return
    }
    if (
      !(event.target instanceof HTMLElement) ||
      event.target.closest('input, textarea, [contenteditable], [role="menu"], [role="dialog"]')
    ) {
      return
    }
    const row = event.target.closest<HTMLElement>('[data-queue-row]')
    if (!row && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      return
    }
    const index = visible.findIndex((issue) => `queue-${issue.id}` === row?.id)
    const target =
      index === -1
        ? next
          ? 0
          : visible.length - 1
        : Math.max(0, Math.min(visible.length - 1, index + (next ? 1 : -1)))
    event.preventDefault()
    event.currentTarget.ownerDocument.getElementById(`queue-${visible[target]?.id}`)?.focus()
  }

  return (
    <section
      aria-labelledby="queue-heading"
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={navigate}
    >
      <header className="shrink-0 border-b bg-sidebar text-sidebar-foreground">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-3 py-3 sm:px-6 sm:py-4">
          <div className="flex items-center gap-2.5">
            <div className="grid size-8 place-items-center rounded-md border bg-background text-muted-foreground">
              <ListTodo className="size-4" aria-hidden="true" />
            </div>
            <div className="flex flex-wrap items-center gap-x-2">
              <span className="text-sm text-muted-foreground">Quirky</span>
              <ChevronRight className="size-3 text-muted-foreground" aria-hidden="true" />
              <h1 id="queue-heading" className="text-sm font-semibold">
                Issues
              </h1>
            </div>
          </div>
          <NewIssueButton onClick={create} />
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="border-b">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-2 px-3 py-3 sm:px-6">
            <div
              role="group"
              aria-label="Issue filter"
              className="mr-auto flex items-center gap-0.5 rounded-lg border bg-muted/50 p-0.5"
            >
              {filters.map((value) => (
                <Button
                  key={value}
                  data-testid={`queue-filter-${value.toLowerCase()}`}
                  variant="ghost"
                  size="sm"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                  className={cn(
                    'h-7 gap-1.5 px-2.5 text-xs text-muted-foreground',
                    filter === value &&
                      'bg-background text-foreground shadow-xs hover:bg-background'
                  )}
                >
                  {value}
                  <span
                    aria-hidden="true"
                    className="font-mono text-2xs tabular-nums text-muted-foreground"
                  >
                    {counts[value]}
                  </span>
                </Button>
              ))}
            </div>
            <div className="flex min-w-0 flex-1 grow basis-full items-center gap-2 sm:flex-none sm:basis-auto">
              <SearchBox value={query} onChange={setQuery} className="min-w-0 flex-1 sm:w-52" />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    data-testid="queue-group"
                    aria-label="Group issues"
                  >
                    <ListFilter aria-hidden="true" /> {grouped ? 'Status' : 'Ungrouped'}{' '}
                    <ChevronDown className="size-3" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup
                    value={grouped ? 'status' : 'none'}
                    onValueChange={(value) => setGrouped(value === 'status')}
                  >
                    <DropdownMenuRadioItem value="status">Group by status</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="none">No grouping</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>
        <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-7xl px-3 pb-4 sm:px-6">
            <div
              aria-hidden="true"
              className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background px-2 py-2 text-2xs font-semibold uppercase text-muted-foreground sm:gap-3"
            >
              <div className={cn(columns, 'flex-1')}>
                <span>P</span>
                <span>ID</span>
                <span>Title</span>
                <span className="hidden sm:block">Label</span>
              </div>
              <span className="w-29">Status</span>
            </div>
            {!results.length && (
              <div className="flex flex-col items-center gap-2 px-4 py-14 text-sm text-muted-foreground">
                <Inbox className="size-7" aria-hidden="true" />
                No matching issues
              </div>
            )}
            {groups.map(
              ({ status, rows }) =>
                rows.length > 0 && (
                  <div key={status ?? 'all'}>
                    {status && (
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid={`queue-section-${status}`}
                        aria-expanded={!collapsed[status]}
                        aria-controls={`queue-group-${status}`}
                        className="h-8 w-full justify-start gap-2 rounded-none border-b bg-muted/35 px-2 text-xs"
                        onClick={() =>
                          setCollapsed((previous) => ({ ...previous, [status]: !previous[status] }))
                        }
                      >
                        <ChevronRight
                          className={cn(
                            'size-3 text-muted-foreground',
                            !collapsed[status] && 'rotate-90'
                          )}
                          aria-hidden="true"
                        />
                        <StatusIcon status={status} /> {statusLabel(status)}
                        <span className="font-mono text-2xs text-muted-foreground">
                          {rows.length}
                        </span>
                      </Button>
                    )}
                    <ul
                      id={status ? `queue-group-${status}` : undefined}
                      hidden={status ? collapsed[status] : false}
                    >
                      {rows.map((issue) => (
                        <li
                          key={issue.uid}
                          className="flex items-center gap-2 border-b pr-2 hover:bg-accent data-[current=true]:bg-accent sm:gap-3"
                          data-current={selected?.issue.id === issue.id ? 'true' : undefined}
                        >
                          <Button
                            id={`queue-${issue.id}`}
                            data-queue-row
                            aria-haspopup="dialog"
                            variant="ghost"
                            size="sm"
                            tabIndex={active === issue.id ? 0 : -1}
                            aria-keyshortcuts="ArrowDown ArrowUp J K"
                            onFocus={() => setCursor(issue.id)}
                            onClick={() => open(issue.id)}
                            className={cn(
                              columns,
                              'h-auto min-h-10 min-w-0 flex-1 scroll-mt-8 justify-normal rounded-none px-2 py-1 text-left font-normal whitespace-normal hover:bg-transparent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
                            )}
                          >
                            <PriorityIcon priority={issue.priority} />
                            <span className="font-mono text-2xs text-muted-foreground">
                              {issue.id}
                            </span>
                            <span className="line-clamp-2 min-w-0 text-sm font-medium sm:block sm:truncate">
                              {issue.title}
                            </span>
                            <span className="hidden min-w-0 truncate sm:block">
                              {issue.labels[0] && <LabelChip label={issue.labels[0]} />}
                            </span>
                          </Button>
                          <div className="flex w-29 shrink-0">
                            <MoveMenu issue={issue} move={move} />
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )
            )}
          </div>
        </div>
      </div>
      <footer className="shrink-0 border-t bg-sidebar text-muted-foreground">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-3 py-2 text-xs sm:px-6">
          <span role="status">
            {results.length} {results.length === 1 ? 'issue' : 'issues'}
          </span>
          <span className="hidden items-center gap-1.5 sm:flex">
            <ShortcutKeyCombo keys={['J']} />
            <ShortcutKeyCombo keys={['K']} /> Navigate
            <ShortcutKeyCombo keys={['Enter']} className="ml-2" /> Open
          </span>
        </div>
      </footer>
      {selected && (
        <Sheet defaultOpen key={selected.issue.id}>
          <SheetContent
            side="right"
            aria-describedby={undefined}
            portalContainer={document.getElementById('storybook-root') ?? undefined}
            className="w-full motion-reduce:animate-none! sm:w-3/4"
            overlayClassName="bg-black/35 backdrop-blur-none motion-reduce:animate-none!"
            onCloseAutoFocus={(event) => {
              // Keep the inspector mounted through the slide-out, even if a move hid its row.
              event.preventDefault()
              close()
              const row = document.getElementById(`queue-${selected.issue.id}`)
              const target = row?.getClientRects().length
                ? row
                : document.getElementById(active ? `queue-${active}` : 'issue-search')
              target?.focus()
            }}
          >
            <SheetHeader className="shrink-0 border-b px-5 py-3.5 sm:px-8">
              <SheetTitle className="text-sm">Issue details</SheetTitle>
            </SheetHeader>
            <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
              <IssueInspector detail={selected} move={move} comment={comment} />
            </div>
          </SheetContent>
        </Sheet>
      )}
    </section>
  )
}
