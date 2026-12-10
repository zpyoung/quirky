import { Workflow } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  selectActiveOneOffByWorkspace,
  selectOneOffWaitingDecisionCount
} from '@/fork-workstreams/one-off-run-selectors'
import { selectCurrentPipelineStage } from '@/fork-workstreams/workstream-selectors'
import { selectStageStuckSummary } from '@/fork-workstreams/workstreams-slice'
import { translate } from '@/i18n/i18n'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import type { WorkspaceKey } from '../../../../shared/folder-workspace-types'
import { hasGateFailure } from './dashboard/PipelineStageList'

const K = 'components.fork-workstreams.oneOffRow'

/** Stage chip on a worktree row while a one-off pipeline run is active there; opens the run dashboard. */
export function OneOffStageChip({
  hostId,
  workspaceKey
}: {
  hostId: string
  workspaceKey: WorkspaceKey
}): React.JSX.Element | null {
  const workstream = useAppStore((state) =>
    selectActiveOneOffByWorkspace(state, hostId, workspaceKey)
  )
  const waitingCount = useAppStore((state) =>
    workstream ? selectOneOffWaitingDecisionCount(state, workstream.id) : 0
  )
  const openWorkstreamDashboard = useAppStore((state) => state.openWorkstreamDashboard)
  if (!workstream?.oneOff) {
    return null
  }

  const summary = selectCurrentPipelineStage(workstream)
  const failing = summary
    ? hasGateFailure(summary.state) || selectStageStuckSummary(workstream, summary) !== null
    : false
  const label = summary
    ? translate(`${K}.chip`, '{{stage}} {{index}}/{{total}}', {
        stage: summary.stage.name,
        index: summary.index + 1,
        total: summary.total
      })
    : translate(`${K}.starting`, 'Starting')
  const pipelineName = workstream.pipelineRun?.definition.name ?? workstream.name
  const tooltip = translate(`${K}.tooltip`, '{{pipeline}} · {{stage}} · started {{time}}', {
    pipeline: pipelineName,
    stage: summary?.stage.name ?? translate(`${K}.starting`, 'Starting'),
    time: formatUiRelativeTimeFromDate(workstream.oneOff.startedAt)
  })

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid="one-off-stage-chip"
          aria-label={tooltip}
          className={cn(
            'inline-flex h-4 max-w-40 shrink-0 cursor-pointer items-center gap-1 rounded border px-1 text-[10px] font-medium leading-none outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            failing
              ? 'border-destructive/40 bg-destructive/10 text-destructive'
              : 'border-primary/30 bg-primary/10 text-primary'
          )}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            openWorkstreamDashboard(workstream.id)
          }}
        >
          <Workflow className="size-2.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{label}</span>
          {waitingCount > 0 ? (
            <Badge
              variant="secondary"
              data-testid="one-off-stage-chip-count"
              className="h-3 min-w-3 rounded-full px-1 text-[9px] leading-none"
            >
              {waitingCount}
            </Badge>
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
