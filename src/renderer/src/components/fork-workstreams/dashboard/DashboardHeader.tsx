import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Switch } from '@/components/ui/switch'
import type { CloseWorkstreamModalData } from '@/fork-workstreams/workstreams-slice'
import {
  selectCurrentPipelineStage,
  selectWorkstreamHomeHostId,
  selectWorkstreamPipelinesCapable
} from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { useAppStore } from '@/store'
import { isOneOffWorkstream } from '../../../../../shared/fork-workstreams/one-off-run'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { StopOneOffRunDialog } from '../StopOneOffRunDialog'
import { SkipStageDialog } from '../StageDetailSheet'
import { focusWorkstreamHome } from '../workstream-home-navigation'

const K = 'components.fork-workstreams.dashboard'

/** Name, tracker and branch chips, the liaison switch, and the standing rules, home folder and close entry points. */
export function DashboardHeader({
  workstream,
  ruleCount,
  onOpenRules
}: {
  workstream: Workstream
  ruleCount: number
  onOpenRules: () => void
}): React.JSX.Element {
  const [pending, setPending] = useState(false)
  const homeHostId = useAppStore((state) => selectWorkstreamHomeHostId(state, workstream))
  const runWorkstreamMutation = useAppStore((state) => state.runWorkstreamMutation)
  const [skipOpen, setSkipOpen] = useState(false)
  const [stopOpen, setStopOpen] = useState(false)
  const oneOff = isOneOffWorkstream(workstream) ? workstream.oneOff : null
  const pipelinesCapable = useAppStore((state) =>
    selectWorkstreamPipelinesCapable(state, homeHostId)
  )
  const openModal = useAppStore((state) => state.openModal)
  const currentStage = selectCurrentPipelineStage(workstream)
  const canSkipStage = Boolean(
    workstream.pipelineRun?.status === 'running' &&
    currentStage &&
    currentStage.state.status !== 'passed' &&
    currentStage.state.status !== 'skipped'
  )
  const liaisonOn = workstream.settings.liaisonEnabled === true
  const showPipelineMenu = pipelinesCapable && (!oneOff || (canSkipStage && currentStage !== null))

  const toggleLiaison = (enabled: boolean): void => {
    setPending(true)
    runWorkstreamMutation(workstream.id, 'setLiaisonEnabled', { id: workstream.id, enabled })
      .catch((error: unknown) =>
        toast.error(
          translate(
            'components.fork-workstreams.dashboard.liaisonToggleFailed',
            'Could not change the liaison setting'
          ),
          { description: error instanceof Error ? error.message : undefined }
        )
      )
      .finally(() => setPending(false))
  }

  return (
    <header className="flex flex-wrap items-center gap-2" data-testid="dashboard-header">
      <h1 className="min-w-0 truncate text-lg font-semibold">{workstream.name}</h1>
      {oneOff ? (
        <span
          className="min-w-0 truncate text-sm text-muted-foreground"
          data-testid="one-off-header"
        >
          {translate(
            `${K}.oneOffHeader`,
            'One-off run · {{workspace}} · {{pipeline}} · started by {{starter}} {{time}}',
            {
              workspace: oneOff.workspaceLabel,
              pipeline: workstream.pipelineRun?.definition.name ?? workstream.name,
              starter:
                oneOff.startedBy.kind === 'user'
                  ? translate(`${K}.oneOffStarterYou`, 'you')
                  : (oneOff.startedBy.label ?? translate(`${K}.oneOffStarterAgent`, 'an agent')),
              time: formatUiRelativeTimeFromDate(oneOff.startedAt)
            }
          )}
        </span>
      ) : (
        <>
          {workstream.tracker ? (
            <Badge variant="secondary" title={workstream.tracker.title}>
              {workstream.tracker.key}
            </Badge>
          ) : null}
          <Badge variant="outline">{workstream.branchBase}</Badge>
        </>
      )}
      <span className="flex-1" />
      {oneOff ? null : (
        <label className="flex items-center gap-2 text-sm">
          <Switch
            checked={liaisonOn}
            disabled={pending}
            onCheckedChange={toggleLiaison}
            aria-label={translate(
              'components.fork-workstreams.dashboard.liaisonSwitchLabel',
              'Liaison'
            )}
          />
          {liaisonOn
            ? translate('components.fork-workstreams.dashboard.liaisonOn', 'Liaison on')
            : translate('components.fork-workstreams.dashboard.liaisonOff', 'Liaison off')}
        </label>
      )}
      {showPipelineMenu ? (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="sm" data-testid="pipeline-menu">
                {translate('components.fork-workstreams.pipelines.dashboard.menuLabel', 'Pipeline')}
                <ChevronDown className="size-3.5" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {oneOff ? null : (
                <DropdownMenuItem
                  onSelect={() => openModal('change-pipeline', { workstreamId: workstream.id })}
                >
                  {translate(
                    'components.fork-workstreams.pipelines.dashboard.changePipeline',
                    'Change pipeline…'
                  )}
                </DropdownMenuItem>
              )}
              {canSkipStage && currentStage ? (
                <DropdownMenuItem onSelect={() => setSkipOpen(true)}>
                  {translate(
                    'components.fork-workstreams.pipelines.dashboard.skipStage',
                    'Skip stage…'
                  )}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          {currentStage ? (
            <SkipStageDialog
              workstreamId={workstream.id}
              stageId={currentStage.stage.id}
              stageName={currentStage.stage.name}
              required={currentStage.stage.required}
              open={skipOpen}
              onOpenChange={setSkipOpen}
            />
          ) : null}
        </>
      ) : null}
      <Button type="button" variant="outline" size="sm" onClick={onOpenRules}>
        {translate(
          'components.fork-workstreams.dashboard.standingRules',
          'Standing rules ({{count}})',
          {
            count: ruleCount
          }
        )}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => focusWorkstreamHome({ ...workstream.home, hostId: homeHostId })}
      >
        {translate('components.fork-workstreams.panel.openFolder', 'Open folder')}
      </Button>
      {oneOff ? (
        <>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            data-testid="stop-one-off-run"
            onClick={() => setStopOpen(true)}
          >
            {translate(`${K}.oneOffStopRun`, 'Stop run')}
          </Button>
          <StopOneOffRunDialog workstream={workstream} open={stopOpen} onOpenChange={setStopOpen} />
        </>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            const data: CloseWorkstreamModalData = { workstreamId: workstream.id }
            openModal('close-workstream', data)
          }}
        >
          {translate('components.fork-workstreams.panel.close', 'Close workstream…')}
        </Button>
      )}
    </header>
  )
}
