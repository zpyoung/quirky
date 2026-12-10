import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import AgentLaunchPicker, { type AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'
import { useDetectedAgents, type AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { translate } from '@/i18n/i18n'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { useAppStore } from '@/store'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import type { TuiAgent } from '../../../../shared/tui-agent'
import {
  DEFAULT_DISABLED_TUI_AGENTS,
  filterEnabledTuiAgents
} from '../../../../shared/tui-agent-selection'

function useOrchestratorAgent(pickedAgent: TuiAgent | null, target: AgentDetectionTarget) {
  const { detectedIds } = useDetectedAgents(target)
  const defaultAgent = useAppStore((s) => s.settings?.defaultTuiAgent ?? null)
  const disabledAgents = useAppStore(
    (s) => s.settings?.disabledTuiAgents ?? DEFAULT_DISABLED_TUI_AGENTS
  )
  const enabled = detectedIds ? filterEnabledTuiAgents(detectedIds, disabledAgents) : []
  const agents = getAgentCatalog()
    .filter((entry) => enabled.includes(entry.id))
    .sort((a, b) => Number(b.id === defaultAgent) - Number(a.id === defaultAgent))
  const agent =
    pickedAgent ??
    (defaultAgent && defaultAgent !== 'blank' && agents.some((entry) => entry.id === defaultAgent)
      ? defaultAgent
      : (agents[0]?.id ?? null))
  return { defaultAgent, agent }
}

export function RunPipelineOptions({
  open,
  onOpenChange,
  stages,
  startStageId,
  onStartStageChange,
  pick,
  onPickChange,
  agentTarget
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  stages: readonly { id: string; name: string }[]
  startStageId: string
  onStartStageChange: (stageId: string) => void
  pick: AgentLaunchPick
  onPickChange: (pick: AgentLaunchPick) => void
  agentTarget: AgentDetectionTarget
}): React.JSX.Element {
  const { defaultAgent, agent } = useOrchestratorAgent(
    isTuiAgent(pick.agent) ? pick.agent : null,
    agentTarget
  )
  const orchestratorLabel = translate(
    'components.fork-workstreams.one-off-dialogs.run.orchestrator',
    'Orchestrator'
  )
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger variant="row" data-testid="run-pipeline-options">
        {translate('components.fork-workstreams.one-off-dialogs.run.options', 'Options')}
        <ChevronRight
          className="size-3.5 transition-transform group-data-[state=open]:rotate-90"
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 pt-1">
        <div className="min-w-0 space-y-1.5">
          <label
            htmlFor="run-pipeline-start-stage"
            className="text-xs font-medium text-muted-foreground"
          >
            {translate(
              'components.fork-workstreams.one-off-dialogs.run.startStage',
              'Start at stage'
            )}
          </label>
          <Select value={startStageId} onValueChange={onStartStageChange}>
            <SelectTrigger
              id="run-pipeline-start-stage"
              data-testid="run-pipeline-start-stage"
              className="w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {stages.map((stage, index) => (
                <SelectItem key={stage.id} value={stage.id}>
                  {`${index + 1} · ${stage.name}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">{orchestratorLabel}</label>
          <AgentLaunchPicker
            target={agentTarget}
            value={{ agent, overrides: pick.overrides }}
            ariaLabel={orchestratorLabel}
            onValueChange={(next) => {
              if (isTuiAgent(next.agent)) {
                onPickChange(next)
              }
            }}
            defaultAgent={defaultAgent}
            allowBlankTerminal={false}
            triggerClassName="h-9 w-full min-w-0 border-input text-sm focus:border-ring focus:ring-[3px] focus:ring-ring/50"
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
