import type { LoopAcceptUnmeasuredParams } from '../../../../shared/fork-loops/adaptive-loop-api'
import { redactObjectiveExplanation } from '../../../../shared/fork-loops/adaptive-iteration-detail'
import {
  adaptiveTrend,
  type AdaptiveLoopView
} from '../../../../shared/fork-loops/adaptive-loop-view'
import {
  DEFAULT_CONFIRM_READINGS,
  tradeoffMetrics,
  type AdaptiveLoopConfig
} from '../../../../shared/fork-loops/adaptive-objective'
import { LOOPS_ATTEMPTS_RUNTIME_CAPABILITY } from '../../../../shared/fork-loops/capability'
import { currentReason } from '../../../../shared/fork-loops/adaptive-signal-name'
import type { IterationDetail } from '../../../../shared/fork-loops/api'
import {
  loopRecoveryOf,
  waitsNameStartedAgents
} from '../../../../shared/fork-loops/loop-recovery-text'
import type { IterationSummary, LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import type { LoopHost } from '../loop-host'
import { AdaptiveNextStep, AdaptiveSummary } from './AdaptiveSummary'
import { AdaptiveTrend } from './AdaptiveTrend'
import { LoopAgentsPanel } from './LoopAgentsPanel'
import { LoopAttemptTimeline } from './LoopAttemptTimeline'
import { LoopBudgetPanel } from './LoopBudgetPanel'
import { loopNamesAgents } from './loop-agent-names'
import { loopReasonLabel } from './loop-reason-label'
import { LoopRacePanel } from './LoopRacePanel'
import { LoopResults } from './LoopResults'

export function AdaptiveGoalPanel({
  loop,
  adaptive,
  view,
  iterations,
  host,
  capabilities,
  busy,
  onAccept,
  onOpenIteration
}: {
  loop: LoopSnapshot
  adaptive: AdaptiveLoopConfig
  /** What the host recorded about the latest iterations; null until it answers. */
  iterations: readonly IterationDetail[] | null
  view: AdaptiveLoopView
  host: LoopHost
  capabilities: readonly string[] | null
  busy: boolean
  onAccept: (params: LoopAcceptUnmeasuredParams) => void
  onOpenIteration: (iteration: Pick<IterationSummary, 'n' | 'attempt'>) => void
}): React.JSX.Element {
  const { objective } = adaptive
  const revision = loop.objective?.revision
  const explanation = view.evidenceIsCurrent ? loop.objective?.decision?.explanation : undefined
  const reason = explanation
    ? currentReason(adaptive, redactObjectiveExplanation(explanation), loopReasonLabel)
    : ''
  return (
    <div className="space-y-3">
      <AdaptiveSummary
        view={view}
        confirmReadings={
          objective.kind === 'complete'
            ? 1
            : (objective.metric.confirmReadings ?? DEFAULT_CONFIRM_READINGS)
        }
      />
      <AdaptiveNextStep next={view.next} reason={reason === '' ? null : reason} />
      {objective.kind === 'complete' || iterations === null || revision === undefined ? null : (
        <AdaptiveTrend
          points={adaptiveTrend(iterations, objective.kind, revision)}
          unit={objective.metric.unit}
        />
      )}
      {loop.budget ? (
        <LoopBudgetPanel
          loopId={loop.id}
          loopState={loop.state}
          budget={loop.budget}
          caps={loop.config.caps}
          host={host}
          busy={busy}
          onAccept={onAccept}
          saysUnverifiedAgents={!waitsNameStartedAgents(loopRecoveryOf(loop, capabilities))}
        />
      ) : null}
      {loop.agents ? (
        <LoopAgentsPanel
          loop={loop}
          summary={loop.agents}
          host={host}
          capabilities={capabilities}
        />
      ) : null}
      {tradeoffMetrics(objective).length > 0 ? (
        <LoopResults loop={loop} adaptive={adaptive} host={host} capabilities={capabilities} />
      ) : null}
      <LoopRacePanel loop={loop} adaptive={adaptive} host={host} capabilities={capabilities} />
      {capabilities?.includes(LOOPS_ATTEMPTS_RUNTIME_CAPABILITY) ? (
        <LoopAttemptTimeline
          loopId={loop.id}
          host={host}
          // the next action is added to an attempt after it ended
          version={`${loop.id}:${loop.iterationsCompleted}:${loop.recentIterations.length}:${loop.objective?.decision?.at ?? ''}`}
          adaptive={adaptive}
          revision={revision ?? 1}
          namesAgents={loopNamesAgents(loop, capabilities)}
          onOpenIteration={onOpenIteration}
        />
      ) : null}
    </div>
  )
}
