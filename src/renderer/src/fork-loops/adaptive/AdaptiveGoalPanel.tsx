import type { LoopAcceptUnmeasuredParams } from '../../../../shared/fork-loops/adaptive-loop-api'
import { redactObjectiveExplanation } from '../../../../shared/fork-loops/adaptive-iteration-detail'
import {
  adaptiveTrend,
  type AdaptiveLoopView
} from '../../../../shared/fork-loops/adaptive-loop-view'
import {
  DEFAULT_CONFIRM_READINGS,
  tradeoffMetrics,
  type AdaptiveLoopConfig,
  type LoopObjective
} from '../../../../shared/fork-loops/adaptive-objective'
import { LOOPS_ATTEMPTS_RUNTIME_CAPABILITY } from '../../../../shared/fork-loops/capability'
import { currentReason } from '../../../../shared/fork-loops/adaptive-signal-name'
import type { IterationDetail } from '../../../../shared/fork-loops/api'
import type { IterationSummary, LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import type { LoopHost } from '../loop-host'
import { AdaptiveNextStep, AdaptiveSummary } from './AdaptiveSummary'
import { AdaptiveTrend } from './AdaptiveTrend'
import { LoopAttemptTimeline } from './LoopAttemptTimeline'
import { LoopBudgetPanel } from './LoopBudgetPanel'
import { LoopResults } from './LoopResults'

function MetricTrend({
  iterations,
  revision,
  objective
}: {
  iterations: readonly IterationDetail[]
  revision: number
  objective: Exclude<LoopObjective, { kind: 'complete' }>
}): React.JSX.Element {
  const points = adaptiveTrend(
    iterations.map(({ n, attempt, adaptive }) => ({
      n,
      attempt,
      observations: adaptive?.observations ?? []
    })),
    revision
  )
  return <AdaptiveTrend points={points} objective={objective} />
}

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
  const reason = explanation ? currentReason(adaptive, redactObjectiveExplanation(explanation)) : ''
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
        <MetricTrend iterations={iterations} revision={revision} objective={objective} />
      )}
      {loop.budget ? (
        <LoopBudgetPanel
          loopId={loop.id}
          budget={loop.budget}
          caps={loop.config.caps}
          host={host}
          busy={busy}
          onAccept={onAccept}
        />
      ) : null}
      {tradeoffMetrics(objective).length > 0 ? (
        <LoopResults loop={loop} adaptive={adaptive} host={host} capabilities={capabilities} />
      ) : null}
      {capabilities?.includes(LOOPS_ATTEMPTS_RUNTIME_CAPABILITY) ? (
        <LoopAttemptTimeline
          loopId={loop.id}
          host={host}
          // the next action is added to an attempt after it ended
          version={`${loop.id}:${loop.iterationsCompleted}:${loop.recentIterations.length}:${loop.objective?.decision?.at ?? ''}`}
          adaptive={adaptive}
          revision={revision ?? 1}
          iterations={loop.recentIterations}
          onOpenIteration={onOpenIteration}
        />
      ) : null}
    </div>
  )
}
