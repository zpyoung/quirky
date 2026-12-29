import { useState } from 'react'
import { Columns3, Layers3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import {
  KindIcon,
  LabelChip,
  matchesQuery,
  MoveMenu,
  NewIssueButton,
  PriorityIcon,
  SearchBox,
  StatusIcon,
  statusLabel
} from './issue-parts'
import type { DesignProps, IssueRecord, IssueStatus } from './model'

const OPEN_LANES: IssueStatus[] = ['triage', 'backlog', 'todo', 'in_progress']
const CLOSED_LANES: IssueStatus[] = ['done', 'canceled']

function FlowCard({
  issue,
  open,
  move
}: Pick<DesignProps, 'open' | 'move'> & { issue: IssueRecord }) {
  return (
    <Card className="gap-0 border-border p-0 shadow-xs transition-colors hover:border-muted-foreground/35 focus-within:border-ring">
      <div className="flex items-center justify-between gap-2 px-3 pt-3">
        <span className="font-mono text-2xs tabular-nums text-muted-foreground">{issue.id}</span>
        <div className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
          <KindIcon kind={issue.kind} />
          <PriorityIcon priority={issue.priority} />
        </div>
      </div>
      <Button
        id={`flow-${issue.id}`}
        data-testid={`flow-${issue.id}`}
        type="button"
        variant="ghost"
        className="mx-1.5 mt-1 h-auto min-h-8 justify-start rounded-md px-1.5 py-1 text-left leading-snug whitespace-normal wrap-break-word focus-visible:ring-inset"
        onClick={() => open(issue.id)}
      >
        {issue.title}
      </Button>
      {issue.labels.length > 0 && (
        <div className="flex flex-wrap gap-1 px-3 pt-1 pb-2">
          {issue.labels.map((label) => (
            <LabelChip key={label.name} label={label} />
          ))}
        </div>
      )}
      <div className="mx-3 mt-1 flex items-center border-t border-border pt-1.5 pb-2">
        <MoveMenu issue={issue} move={move} />
      </div>
    </Card>
  )
}

export function Flow({ issues, open, create, move }: DesignProps) {
  const [query, setQuery] = useState('')
  const [view, setView] = useState<'open' | 'closed'>('open')
  const lanes = new Map(
    (view === 'open' ? OPEN_LANES : CLOSED_LANES).map((status) => [
      status,
      new Array<IssueRecord>()
    ])
  )
  let count = 0
  for (const issue of issues) {
    const lane = lanes.get(issue.status)
    if (lane && matchesQuery(issue, query)) {
      lane.push(issue)
      count++
    }
  }

  return (
    <>
      <header className="shrink-0 border-b border-border bg-background">
        <div className="mx-auto max-w-400 px-4 pt-5 sm:px-6 sm:pt-7">
          <div className="flex items-end justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <span className="grid size-6 place-items-center rounded-md border border-border bg-secondary text-secondary-foreground">
                  <Layers3 aria-hidden="true" className="size-3.5" />
                </span>
                Quirky
              </div>
              <h1 className="mt-2 text-3xl font-semibold tracking-tight">Issues</h1>
            </div>
            <NewIssueButton onClick={create} />
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-3 sm:mt-5">
            <div
              role="group"
              aria-label="Issue scope"
              className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-muted/50 p-0.5"
            >
              {(['open', 'closed'] as const).map((scope) => (
                <Button
                  key={scope}
                  data-testid={`flow-${scope}`}
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-pressed={view === scope}
                  onClick={() => setView(scope)}
                  className={cn(
                    'px-3',
                    view === scope
                      ? 'bg-background shadow-xs hover:bg-background dark:hover:bg-background'
                      : 'text-muted-foreground'
                  )}
                >
                  {scope === 'open' ? 'Open' : 'Closed'}
                </Button>
              ))}
            </div>
            <SearchBox value={query} onChange={setQuery} className="w-full sm:w-60" />
          </div>
        </div>
      </header>
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto bg-sidebar text-sidebar-foreground">
        <div className="mx-auto flex min-h-full max-w-400 flex-col px-4 pt-4 pb-6 sm:px-6">
          <div className="mb-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-2 font-medium">
              <Columns3 aria-hidden="true" className="size-4" />
              Workflow board
            </span>
            <span role="status" className="tabular-nums">
              {count} {count === 1 ? 'issue' : 'issues'}
            </span>
          </div>
          <div
            className={cn(
              'grid flex-1 gap-3 sm:grid-cols-2',
              view === 'open' ? 'min-[56rem]:grid-cols-4' : 'max-w-3xl'
            )}
          >
            {Array.from(lanes, ([status, cards]) => (
              <section
                key={status}
                aria-labelledby={`flow-lane-${status}`}
                data-testid={`flow-lane-${status}`}
                className="min-w-0 rounded-xl border border-border bg-background/55"
              >
                <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
                  <span className="grid size-6 shrink-0 place-items-center rounded-md border border-border bg-card text-card-foreground">
                    <StatusIcon status={status} />
                  </span>
                  <h2 id={`flow-lane-${status}`} className="min-w-0 flex-1 text-sm font-semibold">
                    {statusLabel(status)}
                  </h2>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-2xs font-medium tabular-nums text-muted-foreground">
                    {cards.length}
                  </span>
                </div>
                {cards.length > 0 ? (
                  <ul className="grid gap-2 p-2">
                    {cards.map((issue) => (
                      <li key={issue.uid} className="min-w-0">
                        <FlowCard issue={issue} open={open} move={move} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mx-2 my-2 rounded-lg border border-dashed border-border px-3 py-5 text-center text-xs text-muted-foreground">
                    {query.trim() ? 'No matches' : 'No issues'}
                  </p>
                )}
              </section>
            ))}
          </div>
        </div>
      </div>
    </>
  )
}
