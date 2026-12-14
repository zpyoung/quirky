import { translate } from '@/i18n/i18n'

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
  repoCount
}: {
  needsYou: number
  working: number
  todosDone: number
  todosTotal: number
  prCount: number
  repoCount: number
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
    </div>
  )
}
