import type { LoopAcceptUnmeasuredParams } from '../../../../shared/fork-loops/adaptive-loop-api'
import { redactObjectiveExplanation } from '../../../../shared/fork-loops/adaptive-iteration-detail'
import {
  ADAPTIVE_TREND_LIMIT,
  adaptiveTrend,
  type AdaptiveLoopView
} from '../../../../shared/fork-loops/adaptive-loop-view'
import {
  DEFAULT_CONFIRM_READINGS,
  type LoopObjective
} from '../../../../shared/fork-loops/adaptive-objective'
import { LOOPS_ATTEMPTS_RUNTIME_CAPABILITY } from '../../../../shared/fork-loops/capability'
import type { LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import type { LoopHost } from '../loop-host'
import { AdaptiveNextStep, AdaptiveSummary } from './AdaptiveSummary'
import { AdaptiveTrend } from './AdaptiveTrend'
import { LoopAttemptTimeline } from './LoopAttemptTimeline'
import { LoopBudgetPanel } from './LoopBudgetPanel'
import { useLoopHostRead } from './use-loop-host-read'

function MetricTrend({
  loop,
  objective,
  host
}: {
  loop: LoopSnapshot
  objective: Exclude<LoopObjective, { kind: 'complete' }>
  host: LoopHost
}): React.JSX.Element | null {
  const revision = loop.objective?.revision
  const evidence = loop.objective?.decision?.at
  const { data } = useLoopHostRead(
    host,
    revision === undefined || evidence === undefined ? null : `${loop.id}:${revision}:${evidence}`,
    (api) => api.iterations(loop.id, { limit: ADAPTIVE_TREND_LIMIT })
  )
  if (data === null || revision === undefined) {
    return null
  }
  const points = adaptiveTrend(
    data.map(({ n, attempt, adaptive }) => ({
      n,
      attempt,
      observations: adaptive?.observations ?? []
    })),
    revision
  )
  return <AdaptiveTrend points={points} objective={objective} />
}

/** Everything the rail adds for a loop with a goal. */
export function AdaptiveGoalPanel({
  loop,
  objective,
  view,
  host,
  capabilities,
  busy,
  onAccept
}: {
  loop: LoopSnapshot
  objective: LoopObjective
  view: AdaptiveLoopView
  host: LoopHost
  capabilities: readonly string[] | null
  busy: boolean
  onAccept: (params: LoopAcceptUnmeasuredParams) => void
}): React.JSX.Element {
  const explanation = view.evidenceIsCurrent ? loop.objective?.decision?.explanation : undefined
  const reason = explanation ? redactObjectiveExplanation(explanation).detail : ''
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
      {objective.kind === 'complete' ? null : (
        <MetricTrend loop={loop} objective={objective} host={host} />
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
      {capabilities?.includes(LOOPS_ATTEMPTS_RUNTIME_CAPABILITY) ? (
        <LoopAttemptTimeline
          loopId={loop.id}
          host={host}
          version={`${loop.id}:${loop.iterationsCompleted}:${loop.recentIterations.length}`}
        />
      ) : null}
    </div>
  )
}
