import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { WorkstreamLiaisonView } from '@/fork-workstreams/workstream-selectors'
import type { WorkstreamDashboardTab } from '@/fork-workstreams/workstreams-slice'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { OrchestratorState } from '../../../../../shared/fork-workstreams/workstream-types'

const TRIGGER_CLASS = 'flex-none'

function liaisonLabel(liaisonState: WorkstreamLiaisonView): string {
  if (liaisonState === 'disabled') {
    return translate('components.fork-workstreams.dashboard.tabLiaisonOff', 'Liaison · off')
  }
  if (liaisonState === 'stopped') {
    return translate(
      'components.fork-workstreams.dashboard.tabLiaisonStopped',
      'Liaison · not running'
    )
  }
  return translate('components.fork-workstreams.dashboard.tabLiaison', 'Liaison')
}

function OrchestratorStatus({ state }: { state: OrchestratorState }): React.JSX.Element | null {
  if (state === 'stopped') {
    return (
      <>
        <span
          data-testid="orchestrator-tab-dot"
          data-state="stopped"
          aria-hidden="true"
          className="size-1.5 rounded-full bg-agent-failed"
        />
        <span className="sr-only">
          {translate('components.fork-workstreams.dashboard.tabOrchestratorStopped', 'stopped')}
        </span>
      </>
    )
  }
  if (state === 'restarting') {
    return (
      <>
        <span
          data-testid="orchestrator-tab-dot"
          data-state="restarting"
          aria-hidden="true"
          className="size-1.5 rounded-full bg-agent-question"
        />
        <span className="sr-only">
          {translate(
            'components.fork-workstreams.dashboard.tabOrchestratorRestarting',
            'restarting'
          )}
        </span>
      </>
    )
  }
  return null
}

/**
 * The dashboard's fixed views. The orchestrator sits at the far end, muted, and shows a status dot
 * only while it is restarting or stopped, so it stays reachable without asking for attention.
 */
export function DashboardTabSwitcher({
  tab,
  onTabChange,
  liaisonState,
  orchestratorState
}: {
  tab: WorkstreamDashboardTab
  onTabChange: (tab: WorkstreamDashboardTab) => void
  liaisonState: WorkstreamLiaisonView
  orchestratorState: OrchestratorState
}): React.JSX.Element {
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        if (value === 'dashboard' || value === 'liaison' || value === 'orchestrator') {
          onTabChange(value)
        }
      }}
    >
      <TabsList
        variant="line"
        className="w-full"
        aria-label={translate(
          'components.fork-workstreams.dashboard.tabsLabel',
          'Workstream views'
        )}
      >
        <TabsTrigger value="dashboard" className={TRIGGER_CLASS}>
          {translate('components.fork-workstreams.dashboard.tabDashboard', 'Dashboard')}
        </TabsTrigger>
        <TabsTrigger value="liaison" className={TRIGGER_CLASS}>
          {liaisonLabel(liaisonState)}
        </TabsTrigger>
        <TabsTrigger value="orchestrator" className={cn(TRIGGER_CLASS, 'ml-auto')}>
          <span className="text-muted-foreground">
            {translate('components.fork-workstreams.dashboard.tabOrchestrator', 'Orchestrator')}
          </span>
          <OrchestratorStatus state={orchestratorState} />
        </TabsTrigger>
      </TabsList>
    </Tabs>
  )
}
