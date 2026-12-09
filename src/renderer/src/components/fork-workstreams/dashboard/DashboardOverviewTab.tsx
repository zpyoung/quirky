import { useMemo } from 'react'
import {
  selectCurrentPipelineStage,
  selectLiaisonState,
  selectWaitingDecisionCount,
  selectWorkstreamDecisions,
  selectWorkstreamHomeHostId,
  selectWorkstreamMemberSessions,
  selectWorkstreamPipelinesCapable,
  selectWorkstreamRollup
} from '@/fork-workstreams/workstream-selectors'
import { selectStageDecisions, selectStageStuckSummary } from '@/fork-workstreams/workstreams-slice'
import {
  effectiveAttempts,
  effectiveRoundCap
} from '../../../../../shared/fork-workstreams/pipeline-stage-rules'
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
import { PipelineCard, stageGateLabel } from './PipelineCard'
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
  const homeHostId = useAppStore((s) => selectWorkstreamHomeHostId(s, workstream))
  const pipelinesCapable = useAppStore((s) => selectWorkstreamPipelinesCapable(s, homeHostId))
  const hasPipeline = pipelinesCapable && Boolean(workstream.pipelineRun)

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
    !stalledWorkers?.length &&
    !hasPipeline
  const liaisonUnavailable = liaisonState === 'stopped' || liaisonState === 'disabled'

  const stageStrip = useMemo(() => {
    if (!hasPipeline || !workstream.pipelineRun) {
      return null
    }
    const run = workstream.pipelineRun
    if (run.status === 'completed') {
      return {
        stageLabel: translate(
          'components.fork-workstreams.pipelines.dashboard.stripComplete',
          'Pipeline complete'
        ),
        gateLabel: null,
        highlight: 'success' as const
      }
    }
    if (run.status === 'stopped') {
      return {
        stageLabel: translate(
          'components.fork-workstreams.pipelines.dashboard.stripStopped',
          'Pipeline stopped'
        ),
        gateLabel: null,
        highlight: 'destructive' as const
      }
    }
    const current = selectCurrentPipelineStage(workstream)
    if (!current) {
      return null
    }
    const { stage, state, index, total } = current
    const stageLabel = translate(
      'components.fork-workstreams.pipelines.dashboard.stripStage',
      'Stage {{index}} of {{total}} · {{name}}',
      { index: index + 1, total, name: stage.name }
    )
    if (run.orchestratorUnresponsiveSince) {
      return {
        stageLabel,
        gateLabel: translate(
          'components.fork-workstreams.pipelines.dashboard.stripWaitingOrchestrator',
          'waiting on the orchestrator'
        ),
        highlight: 'destructive' as const
      }
    }
    if (selectStageStuckSummary(workstream, current)) {
      return {
        stageLabel,
        gateLabel: translate(
          'components.fork-workstreams.pipelines.dashboard.stripStuck',
          'session stuck'
        ),
        highlight: 'destructive' as const
      }
    }
    const degraded =
      state.gateResults.some((result) => result.status === 'not-applicable') ||
      selectStageDecisions(workstream, stage.id).some(
        (decision) =>
          decision.state !== 'settled' &&
          decision.stage?.kind === 'stage-approval' &&
          decision.stage.degradedFrom.length > 0
      )
    if (degraded) {
      return {
        stageLabel,
        gateLabel: translate(
          'components.fork-workstreams.pipelines.dashboard.stripFolderApproval',
          "doesn't apply here · your approval instead"
        ),
        highlight: 'warning' as const
      }
    }
    const failed = state.gateResults.some(
      (result) =>
        result.status === 'failed' ||
        result.status === 'check-error' ||
        result.status === 'commit-first' ||
        result.status === 'member-busy'
    )
    if (failed) {
      return {
        stageLabel,
        gateLabel: translate(
          'components.fork-workstreams.pipelines.dashboard.stripAttemptFailed',
          'gate failed · attempt {{attempt}} of {{max}}',
          { attempt: state.attempts, max: effectiveAttempts(stage, state) }
        ),
        highlight: 'destructive' as const
      }
    }
    if (state.status === 'waiting-on-you') {
      return {
        stageLabel,
        gateLabel: stage.interactive
          ? translate(
              'components.fork-workstreams.pipelines.dashboard.stripWaitingSession',
              'waiting for you in the session'
            )
          : translate(
              'components.fork-workstreams.pipelines.dashboard.stripWaitingApproval',
              'waiting on your approval'
            ),
        highlight: 'warning' as const
      }
    }
    if (state.status === 'checking-gate') {
      return {
        stageLabel,
        gateLabel: translate(
          'components.fork-workstreams.pipelines.dashboard.stripCheckingGate',
          'checking gate…'
        ),
        highlight: null
      }
    }
    if (stage.rounds) {
      return {
        stageLabel,
        gateLabel: translate(
          'components.fork-workstreams.pipelines.dashboard.stripRound',
          'round {{round}} of {{max}}',
          { round: Math.max(1, state.round), max: effectiveRoundCap(stage, state) }
        ),
        highlight: null
      }
    }
    return { stageLabel, gateLabel: stageGateLabel(stage), highlight: null }
  }, [hasPipeline, workstream])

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
          pipelineStageLabel={stageStrip?.stageLabel}
          pipelineGateLabel={stageStrip?.gateLabel}
          pipelineStageHighlight={stageStrip?.highlight}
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
            {hasPipeline ? <PipelineCard workstream={workstream} /> : null}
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
