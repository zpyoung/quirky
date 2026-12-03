import { useEffect, useMemo } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ChatSession } from '@/components/chat/session/ChatSession'
import {
  selectLiaisonState,
  selectWaitingDecisionCount,
  selectActiveRules,
  selectWorkstreamDecisions,
  selectWorkstreamHomeHostId,
  selectWorkstreamMemberSessions,
  selectWorkstreamRollup
} from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { isTerminalAskStatus } from '../../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { Decision } from '../../../../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { isStructuredTab } from '../../../../../shared/structured-agent-session-tab'
import { structuredAgentSessionTabId } from '../../../../../shared/structured-agent-session-projection'
import { DecisionDetailSheet } from '../DecisionDetailSheet'
import { StandingRulesSheet } from '../StandingRulesSheet'
import { WorkstreamEscalationCards } from '../WorkstreamDecisionBatchRow'
import { openWorkstreamOrchestrator } from '../WorkstreamsSidebarSection'
import type { WorkstreamTodoOwner } from '../WorkstreamTodos'
import { workspaceIdFromKey } from '../workstream-sidebar-rows'
import { DashboardHeader } from './DashboardHeader'
import { DashboardStatusStrip } from './DashboardStatusStrip'
import { DecisionsCard } from './DecisionsCard'
import { DeliveryCard, useWorkstreamDeliveryRows } from './DeliveryCard'
import { LiaisonDownBanner } from './LiaisonDownBanner'
import { ProgressCard } from './ProgressCard'
import { TeamCard } from './TeamCard'

function LiaisonChat({
  workstream,
  unavailable
}: {
  workstream: Workstream
  unavailable: boolean
}): React.JSX.Element {
  const sessionId = workstream.liaison?.agentSessionId ?? null
  const worktreeId = workspaceIdFromKey(workstream.home.workspaceKey)
  const tabId = sessionId ? structuredAgentSessionTabId(sessionId) : null
  const tab = useAppStore((s) =>
    tabId
      ? (s.unifiedTabsByWorktree[worktreeId] ?? []).find(
          (candidate) => candidate.id === tabId && isStructuredTab(candidate)
        )
      : undefined
  )
  const owner = useAppStore((s) => (tab ? structuredAgentSessionOwnerForTab(s, tab) : null))
  const target = useMemo(() => structuredAgentSessionTargetForHost(owner), [owner])
  const agent = tab?.agentSessionAgent

  return (
    <Card className="min-h-96 overflow-hidden" data-testid="liaison-chat-card">
      <CardHeader>
        <CardTitle>
          {unavailable
            ? translate(
                'components.fork-workstreams.dashboard.chatUnavailable',
                'Liaison · unavailable'
              )
            : translate('components.fork-workstreams.dashboard.chatTitle', 'Liaison')}
        </CardTitle>
      </CardHeader>
      <CardContent className="relative flex min-h-0 flex-1">
        {tab && target && agent && sessionId ? (
          <ChatSession
            key={sessionId}
            tabId={tab.id}
            groupId={tab.groupId}
            sessionId={sessionId}
            target={target}
            agent={agent}
            isVisible
            isFocusedGroup
          />
        ) : (
          <p className="px-4 text-sm text-muted-foreground">
            {translate(
              'components.fork-workstreams.dashboard.chatStarting',
              'The liaison is starting…'
            )}
          </p>
        )}
      </CardContent>
    </Card>
  )
}

function WorkstreamDashboard({ workstream }: { workstream: Workstream }): React.JSX.Element {
  const { id } = workstream
  const rollup = useAppStore((s) => selectWorkstreamRollup(s, id))
  const sessions = useAppStore((s) => selectWorkstreamMemberSessions(s, id))
  const decisions = useAppStore((s) => selectWorkstreamDecisions(s, id))
  const waitingCount = useAppStore((s) => selectWaitingDecisionCount(s, id))
  const ruleCount = useAppStore((s) => selectActiveRules(s, id).length)
  const liaisonState = useAppStore((s) => selectLiaisonState(s, id))
  const pendingAsksByPaneKey = useAppStore((s) => s.pendingAsksByPaneKey)
  const setRightSidebarOpen = useAppStore((s) => s.setRightSidebarOpen)
  const setRightSidebarTab = useAppStore((s) => s.setRightSidebarTab)
  const openStandingRules = useAppStore((s) => s.openStandingRules)
  const openDecisionDetail = useAppStore((s) => s.openDecisionDetail)
  const sheet = useAppStore((s) => s.workstreamDashboardSheet ?? null)
  const closeSheet = useAppStore((s) => s.closeWorkstreamDashboardSheet)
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

  const homeHostId = useAppStore((s) => selectWorkstreamHomeHostId(s, workstream))

  const workerLabelsFor = (decision: Decision | undefined): string[] => {
    // an escalation raised without worker refs still names its source worker
    const sessionIds = new Set([
      ...(decision?.refs.workerSessionIds ?? []),
      ...(decision?.source.workerSessionId ? [decision.source.workerSessionId] : [])
    ])
    return [...sessionIds].flatMap((sessionId) => {
      const label = sessions.find((session) => session.sessionId === sessionId)?.label
      return label ? [label] : []
    })
  }

  const openOrchestrator = (): void =>
    openWorkstreamOrchestrator(
      { ...workstream, home: { ...workstream.home, hostId: homeHostId } },
      { setRightSidebarOpen, setRightSidebarTab }
    )

  const todosDone = workstream.todos.filter((todo) => todo.state === 'done').length
  const prCount = deliveryRows.filter((row) => row.reviewCount > 0).length
  const isEmpty =
    workstream.todos.length === 0 &&
    workstream.members.length === 0 &&
    (workstream.decisions ?? []).length === 0

  return (
    <section
      aria-label={translate(
        'components.fork-workstreams.dashboard.pageLabel',
        'Workstream dashboard'
      )}
      data-testid="workstream-dashboard"
      className="scrollbar-sleek flex h-full min-h-0 flex-1 flex-col gap-4 overflow-auto p-6"
    >
      <DashboardHeader
        workstream={workstream}
        ruleCount={ruleCount}
        onOpenRules={() => openStandingRules(id)}
        onOpenOrchestrator={openOrchestrator}
      />
      {liaisonState === 'stopped' ? (
        <>
          <LiaisonDownBanner workstreamId={id} />
          <WorkstreamEscalationCards workstreamId={id} />
        </>
      ) : null}
      <DashboardStatusStrip
        needsYou={rollup.needsYou + waitingCount}
        working={rollup.working}
        todosDone={todosDone}
        todosTotal={workstream.todos.length}
        prCount={prCount}
        repoCount={deliveryRows.length}
      />
      <div className="grid items-stretch gap-4 lg:grid-cols-2">
        <LiaisonChat workstream={workstream} unavailable={liaisonState === 'stopped'} />
        {isEmpty ? (
          <p
            data-testid="dashboard-empty-hint"
            className="self-start text-sm text-muted-foreground"
          >
            {translate(
              'components.fork-workstreams.dashboard.emptyHint',
              'Nothing here yet. The orchestrator adds todos and workers as it plans. Tell the liaison anything you want it to know.'
            )}
          </p>
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <DecisionsCard
              decisions={decisions}
              waitingCount={waitingCount}
              workerLabelsFor={workerLabelsFor}
              onOpenDetail={(decisionId) => openDecisionDetail(id, decisionId)}
            />
            <ProgressCard workstreamId={id} todos={workstream.todos} owners={owners} />
            <TeamCard
              orchestratorState={workstream.orchestrator.state}
              workers={workers}
              onOpenOrchestrator={openOrchestrator}
            />
            <DeliveryCard rows={deliveryRows} />
          </div>
        )}
      </div>
      {sheet?.kind === 'decision' && sheet.workstreamId === id ? (
        <DecisionDetailSheet
          workstreamId={id}
          decisionId={sheet.decisionId}
          workerLabels={workerLabelsFor(
            (workstream.decisions ?? []).find((decision) => decision.id === sheet.decisionId)
          )}
          onClose={closeSheet}
        />
      ) : null}
      {sheet?.kind === 'rules' && sheet.workstreamId === id ? (
        <StandingRulesSheet workstreamId={id} onClose={closeSheet} />
      ) : null}
    </section>
  )
}

/** The workstream's single entry point: the liaison chat beside decisions, progress, team and delivery. */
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
