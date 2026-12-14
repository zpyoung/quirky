import { useMemo } from 'react'
import {
  selectLiaisonState,
  selectWaitingDecisionCount,
  selectWorkstreamDecisions,
  selectWorkstreamMemberSessions,
  selectWorkstreamRollup
} from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { isTerminalAskStatus } from '../../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { WorkstreamEscalationCards } from '../WorkstreamDecisionBatchRow'
import type { WorkstreamTodoOwner } from '../WorkstreamTodos'
import { DashboardStatusStrip } from './DashboardStatusStrip'
import { DecisionsCard } from './DecisionsCard'
import { DeliveryCard, useWorkstreamDeliveryRows } from './DeliveryCard'
import { DockedLiaisonComposer } from './DockedLiaisonComposer'
import { LiaisonDownBanner } from './LiaisonDownBanner'
import { LiaisonSummaryCard } from './LiaisonSummaryCard'
import { ProgressCard } from './ProgressCard'
import { TeamCard } from './TeamCard'
import { WorkstreamDocsCard } from './WorkstreamDocsCard'
import { workerLabelsForDecision } from './decision-worker-labels'

/**
 * The Dashboard tab: the liaison's summary above cards derived from the workstream record, with
 * the "Ask the liaison" composer docked below. Decisions reach you as escalation cards while the
 * liaison is off or stopped.
 */
export function DashboardOverviewTab({
  workstream
}: {
  workstream: Workstream
}): React.JSX.Element {
  const { id } = workstream
  const rollup = useAppStore((s) => selectWorkstreamRollup(s, id))
  const sessions = useAppStore((s) => selectWorkstreamMemberSessions(s, id))
  const stalledWorkers = useAppStore((s) => s.stalledWorkersById[id])
  const decisions = useAppStore((s) => selectWorkstreamDecisions(s, id))
  const waitingCount = useAppStore((s) => selectWaitingDecisionCount(s, id))
  const liaisonState = useAppStore((s) => selectLiaisonState(s, id))
  const pendingAsksByPaneKey = useAppStore((s) => s.pendingAsksByPaneKey)
  const openDecisionDetail = useAppStore((s) => s.openDecisionDetail)
  const setDashboardTab = useAppStore((s) => s.setWorkstreamDashboardTab)
  const deliveryRows = useWorkstreamDeliveryRows(workstream, sessions)

  const orchestratorSessionId = workstream.orchestrator.agentSessionId
  const workers = useMemo(
    () => sessions.filter((session) => session.sessionId !== orchestratorSessionId),
    [sessions, orchestratorSessionId]
  )
  const owners = useMemo(() => {
    const byId = new Map<string, WorkstreamTodoOwner>()
    for (const session of sessions) {
      byId.set(session.sessionId, {
        label: session.label,
        waiting: (pendingAsksByPaneKey[session.paneKey] ?? []).some(
          (ask) => !isTerminalAskStatus(ask.status)
        )
      })
    }
    if (orchestratorSessionId) {
      byId.set(orchestratorSessionId, {
        label: translate('components.fork-workstreams.panel.orchestrator', 'Orchestrator'),
        waiting: byId.get(orchestratorSessionId)?.waiting ?? false
      })
    }
    return byId
  }, [sessions, pendingAsksByPaneKey, orchestratorSessionId])

  const todosDone = workstream.todos.filter((todo) => todo.state === 'done').length
  const prCount = deliveryRows.filter((row) => row.reviewCount > 0).length
  const isEmpty =
    workstream.todos.length === 0 &&
    workstream.members.length === 0 &&
    (workstream.decisions ?? []).length === 0 &&
    !stalledWorkers?.length
  const liaisonUnavailable = liaisonState === 'stopped' || liaisonState === 'disabled'

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="dashboard-overview">
      <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-6 pb-4">
        {liaisonState === 'stopped' ? <LiaisonDownBanner workstreamId={id} /> : null}
        <LiaisonSummaryCard workstream={workstream} />
        <DashboardStatusStrip
          needsYou={rollup.needsYou + waitingCount}
          working={rollup.working}
          todosDone={todosDone}
          todosTotal={workstream.todos.length}
          prCount={prCount}
          repoCount={deliveryRows.length}
        />
        {liaisonUnavailable ? <WorkstreamEscalationCards workstreamId={id} /> : null}
        {isEmpty ? (
          <p data-testid="dashboard-empty-hint" className="text-sm text-muted-foreground">
            {translate(
              'components.fork-workstreams.dashboard.emptyHint',
              'Nothing here yet. The orchestrator adds todos and workers as it plans. Tell the liaison anything you want it to know.'
            )}
          </p>
        ) : (
          <>
            <DecisionsCard
              decisions={decisions}
              waitingCount={waitingCount}
              workerLabelsFor={(decision) => workerLabelsForDecision(sessions, decision)}
              onOpenDetail={(decisionId) => openDecisionDetail(id, decisionId)}
            />
            <ProgressCard workstreamId={id} todos={workstream.todos} owners={owners} />
            <TeamCard
              orchestratorState={workstream.orchestrator.state}
              workers={workers}
              stalledWorkers={stalledWorkers}
              onOpenOrchestrator={() => setDashboardTab('orchestrator')}
            />
            <DeliveryCard rows={deliveryRows} />
          </>
        )}
        <WorkstreamDocsCard workstream={workstream} />
      </div>
      <div className="shrink-0 border-t border-border bg-background px-6 py-3">
        <DockedLiaisonComposer workstream={workstream} />
      </div>
    </div>
  )
}
