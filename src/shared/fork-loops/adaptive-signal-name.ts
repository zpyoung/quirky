import {
  OBJECTIVE_COMPARISON_ID,
  OBJECTIVE_METRIC_ID,
  tradeoffMetrics,
  type AcceptanceSignal,
  type AdaptiveLoopConfig,
  type HardConstraint
} from './adaptive-objective'
import type { LoopObservation, ObjectiveExplanation, UnmetItem } from './adaptive-observation'
import { redactLoopAttemptText } from './loop-attempt'
import { CRITIC_SIGNAL_ID } from './loop-critic-hold'

type SignalDefinition = Pick<AcceptanceSignal | HardConstraint, 'id' | 'label' | 'probe'>

function measuredText(probe: SignalDefinition['probe']): string {
  switch (probe.kind) {
    case 'evaluator':
      return probe.condition
    case 'rubric':
      return probe.rubric.rubric.criteria.map(({ name }) => name).join(', ')
    default:
      return probe.command
  }
}

/** What people call a check: its label, or else what it runs or asks. */
export function signalName({ id, label, probe }: SignalDefinition): string {
  return label ?? redactLoopAttemptText(measuredText(probe)) ?? id
}

function definitionsOf({ objective, constraints = [] }: AdaptiveLoopConfig): SignalDefinition[] {
  return objective.kind === 'complete'
    ? [...objective.signals, ...constraints]
    : [
        {
          id: OBJECTIVE_METRIC_ID,
          label: objective.metric.label,
          probe: { ...objective.metric, kind: 'command' }
        },
        ...(objective.kind === 'improve' && objective.comparison
          ? [
              {
                id: OBJECTIVE_COMPARISON_ID,
                label: 'Comparison with the best earlier version',
                probe: { kind: 'rubric' as const, rubric: objective.comparison }
              }
            ]
          : []),
        ...tradeoffMetrics(objective).map((metric) => ({
          id: metric.id,
          label: metric.label,
          probe: { ...metric, kind: 'command' as const }
        })),
        ...constraints
      ]
}

/**
 * The name of what an observation measured, which may belong to an earlier goal. Null when neither
 * the host nor the current goal says what it was.
 */
export function observedSignalName(
  adaptive: AdaptiveLoopConfig | undefined,
  { signalId, source }: Pick<LoopObservation, 'signalId'> & Partial<Pick<LoopObservation, 'source'>>
): string | null {
  if (signalId === CRITIC_SIGNAL_ID) {
    return "The critic's review"
  }
  const current = adaptive && definitionsOf(adaptive).find(({ id }) => id === signalId)
  const isCurrent =
    current !== undefined &&
    (source === undefined ||
      source.kind === 'rubric' ||
      source.subject === measuredText(current.probe))
  if (isCurrent) {
    return signalName(current)
  }
  return source && source.kind !== 'rubric' ? redactLoopAttemptText(source.subject) : null
}

const STATUS_WORDS: Record<UnmetItem['status'], string> = {
  failed: 'failed',
  unavailable: "couldn't be measured",
  unobserved: 'not measured yet',
  unclaimed: 'runs when the agent says it is done'
}

/** The host's reason, which gives each unmet check as its id and status, in words people know. */
function namedExplanationDetail(
  { detail, unmet }: Pick<ObjectiveExplanation, 'detail' | 'unmet'>,
  nameOf: (signalId: string) => string | null
): string {
  return unmet.reduce((text, { id, status }) => {
    const name = nameOf(id) ?? id
    return text.replace(`${id} ${status}`, () => `${name}: ${STATUS_WORDS[status]}`)
  }, detail)
}

/** A reason about the goal the loop has now. */
export function currentReason(
  adaptive: AdaptiveLoopConfig,
  explanation: Pick<ObjectiveExplanation, 'detail' | 'unmet'>
): string {
  return namedExplanationDetail(explanation, (signalId) =>
    observedSignalName(adaptive, { signalId })
  )
}

/**
 * The same for the reason of one iteration, whose own observations say what each id measured. A
 * check that never ran has none, and its id only means the same while the goal is unchanged.
 */
export function iterationReason(
  adaptive: AdaptiveLoopConfig | undefined,
  explanation: Pick<ObjectiveExplanation, 'detail' | 'unmet' | 'objectiveRevision'>,
  observations: readonly Parameters<typeof observedSignalName>[1][],
  goalRevision: number | undefined
): string {
  const isCurrentGoal = explanation.objectiveRevision === goalRevision
  return namedExplanationDetail(explanation, (id) => {
    const observation = observations.find(({ signalId }) => signalId === id)
    return observation || isCurrentGoal
      ? observedSignalName(adaptive, observation ?? { signalId: id })
      : null
  })
}
