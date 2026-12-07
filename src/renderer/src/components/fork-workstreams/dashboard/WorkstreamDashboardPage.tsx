import { useEffect } from 'react'
import { selectWorkstreamQuestions } from '@/fork-workstreams/workstream-question-selectors'
import { selectActiveRules, selectLiaisonState } from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { workstreamSessionAsking } from '../../../../../shared/fork-workstreams/workstream-questions'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { DashboardHeader } from './DashboardHeader'
import { DashboardOverviewTab } from './DashboardOverviewTab'
import { DashboardSheets } from './DashboardSheets'
import { DashboardTabSwitcher } from './DashboardTabSwitcher'
import { WorkstreamSessionChat } from './WorkstreamSessionChat'

function WorkstreamDashboard({ workstream }: { workstream: Workstream }): React.JSX.Element {
  const { id } = workstream
  const tab = useAppStore((s) => s.workstreamDashboardTab)
  const setTab = useAppStore((s) => s.setWorkstreamDashboardTab)
  const liaisonState = useAppStore((s) => selectLiaisonState(s, id))
  const questions = useAppStore((s) => selectWorkstreamQuestions(s, id))
  const asking = workstreamSessionAsking(questions)
  const ruleCount = useAppStore((s) => selectActiveRules(s, id).length)
  const openStandingRules = useAppStore((s) => s.openStandingRules)

  return (
    <section
      aria-label={translate(
        'components.fork-workstreams.dashboard.pageLabel',
        'Workstream dashboard'
      )}
      data-testid="workstream-dashboard"
      className="flex h-full min-h-0 flex-1 flex-col gap-3 pt-6"
    >
      <div className="flex shrink-0 flex-col gap-3 px-6">
        <DashboardHeader
          workstream={workstream}
          ruleCount={ruleCount}
          onOpenRules={() => openStandingRules(id)}
        />
        <DashboardTabSwitcher
          tab={tab}
          onTabChange={setTab}
          liaisonState={liaisonState}
          orchestratorState={workstream.orchestrator.state}
          liaisonAsking={asking.liaison}
          orchestratorAsking={asking.orchestrator}
        />
      </div>
      {tab === 'dashboard' ? (
        <DashboardOverviewTab workstream={workstream} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col px-6 pb-6">
          <WorkstreamSessionChat
            workstream={workstream}
            role={tab}
            sessionId={
              tab === 'liaison'
                ? (workstream.liaison?.agentSessionId ?? null)
                : workstream.orchestrator.agentSessionId
            }
          />
        </div>
      )}
      <DashboardSheets workstream={workstream} />
    </section>
  )
}

/** The workstream's front door: a fixed Dashboard, Liaison and Orchestrator switcher under the header. */
export default function WorkstreamDashboardPage(): React.JSX.Element | null {
  const workstreamId = useAppStore((s) => s.activeWorkstreamDashboardId)
  const workstream = useAppStore((s) =>
    workstreamId ? s.workstreamsById[workstreamId] : undefined
  )
  const setActiveView = useAppStore((s) => s.setActiveView)
  const missing = workstream === undefined || workstream.archivedAt !== null

  useEffect(() => {
    if (missing) {
      setActiveView('terminal')
    }
  }, [missing, setActiveView])

  return missing ? null : <WorkstreamDashboard workstream={workstream} />
}
