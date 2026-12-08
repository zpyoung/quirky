import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'

type DashboardStat = {
  key: string
  value: string
  label: string
  highlight?: boolean
}

/** At-a-glance counts; the needs-you stat takes the warning treatment while anything waits on you. */
export function DashboardStatusStrip({
  needsYou,
  working,
  todosDone,
  todosTotal,
  prCount,
  repoCount,
  pipelineStageLabel,
  pipelineGateLabel,
  pipelineStageHighlight
}: {
  needsYou: number
  working: number
  todosDone: number
  todosTotal: number
  prCount: number
  repoCount: number
  pipelineStageLabel?: string | null
  pipelineGateLabel?: string | null
  pipelineStageHighlight?: 'warning' | 'destructive' | 'success' | null
}): React.JSX.Element {
  const stats: DashboardStat[] = [
    {
      key: 'needs-you',
      value: String(needsYou),
      label: translate('components.fork-workstreams.dashboard.statNeedYou', 'need you'),
      highlight: needsYou > 0
    },
    {
      key: 'working',
      value: String(working),
      label: translate('components.fork-workstreams.dashboard.statWorking', 'working')
    },
    {
      key: 'todos',
      value: `${todosDone} / ${todosTotal}`,
      label: translate('components.fork-workstreams.dashboard.statTodos', 'todos done')
    },
    {
      key: 'prs',
      value: repoCount === 0 ? '–' : `${prCount} / ${repoCount}`,
      label: translate('components.fork-workstreams.dashboard.statPrs', 'PRs')
    }
  ]
  return (
    <div
      role="group"
      aria-label={translate(
        'components.fork-workstreams.dashboard.statusLabel',
        'Workstream status'
      )}
      data-testid="dashboard-status-strip"
      className="grid grid-cols-2 gap-2 sm:grid-cols-4"
    >
      {stats.map((stat) => (
        <div
          key={stat.key}
          data-stat={stat.key}
          data-highlight={stat.highlight ? 'true' : undefined}
          className={
            stat.highlight
              ? 'flex items-baseline gap-2 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2 text-status-warning-foreground'
              : 'flex items-baseline gap-2 rounded-lg border border-border bg-card px-3 py-2 text-card-foreground'
          }
        >
          <span className="text-lg font-semibold">{stat.value}</span>
          <span className="text-xs">{stat.label}</span>
        </div>
      ))}
      {pipelineStageLabel ? (
        <div
          data-stat="pipeline-stage"
          data-highlight={pipelineStageHighlight ?? undefined}
          className={cn(
            'col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm sm:col-span-4',
            pipelineStageHighlight === 'warning'
              ? 'border-status-warning-border bg-status-warning-background text-status-warning-foreground'
              : pipelineStageHighlight === 'destructive'
                ? 'border-destructive/40 bg-destructive/10 text-destructive'
                : 'border-border bg-card text-card-foreground'
          )}
        >
          <span className="font-medium">{pipelineStageLabel}</span>
          {pipelineGateLabel ? (
            <Badge variant={pipelineStageHighlight === 'destructive' ? 'destructive' : 'outline'}>
              {pipelineStageHighlight === 'warning' ? (
                <span aria-hidden="true" className="size-1.5 rounded-full bg-status-warning" />
              ) : pipelineStageHighlight === 'success' ? (
                <span aria-hidden="true" className="size-1.5 rounded-full bg-status-success" />
              ) : null}
              {pipelineGateLabel}
            </Badge>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
