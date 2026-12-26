import {
  OBJECTIVE_COMPARISON_ID,
  OBJECTIVE_METRIC_ID,
  tradeoffMetrics,
  type AcceptanceSignal,
  type AdaptiveLoopConfig,
  type HardConstraint
} from './adaptive-objective'
import {
  describeUnmet,
  type LoopObservation,
  type ObjectiveExplanation,
  type UnmetItem
} from './adaptive-observation'
import { redactLoopAttemptText } from './loop-attempt'
import { CRITIC_SIGNAL_ID } from './loop-critic-hold'
import {
  checkReasonText,
  withReasonText,
  type ReasonNameOf,
  type ReasonTextOf
} from './loop-reason-text'
import type { LoopRubricJudgmentView } from './loop-rubric-judgment'

type SignalDefinition = Pick<AcceptanceSignal | HardConstraint, 'id' | 'label' | 'probe'> &
  Partial<Pick<AcceptanceSignal, 'requirementIds'>>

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

type JudgedNames = Pick<LoopRubricJudgmentView, 'signalId' | 'criteria'>

/**
 * What a rubric's own ids are called: as the iteration was judged, or else as the goal has them now.
 * `signalId` is the check the id was reported for; without it only an unmistakable id has a name.
 */
export function rubricNames(
  adaptive: AdaptiveLoopConfig | undefined,
  { signalId, judgments = [] }: { signalId?: string; judgments?: readonly JudgedNames[] }
): ReasonNameOf {
  const judged = judgments
    .filter((judgment) => judgment.signalId === signalId)
    .flatMap(({ criteria }) => criteria)
  const rubrics = (adaptive ? definitionsOf(adaptive) : []).flatMap((definition) =>
    definition.probe.kind === 'rubric'
      ? [{ ...definition, criteria: definition.probe.rubric.rubric.criteria }]
      : []
  )
  const own = rubrics.find(
    ({ id, requirementIds }) =>
      signalId !== undefined && (id === signalId || requirementIds?.includes(signalId))
  )
  return (id, kind) => {
    const constraint = adaptive?.constraints?.find((candidate) => candidate.id === id)
    if (kind === 'constraint') {
      return constraint ? signalName(constraint) : null
    }
    const known = [...judged, ...(own?.criteria ?? [])].find((criterion) => criterion.id === id)
    if (known || constraint) {
      return known?.name ?? (constraint ? signalName(constraint) : null)
    }
    const names = new Set(
      rubrics.flatMap(({ criteria }) =>
        criteria.filter((criterion) => criterion.id === id).map(({ name }) => name)
      )
    )
    const [name] = names
    return names.size === 1 && name !== undefined ? name : null
  }
}

type NamedReason = {
  nameOf: (signalId: string) => string | null
  rubricNamesOf: (signalId?: string) => ReasonNameOf
  textOf: ReasonTextOf
}

const UNMEASURED = /could not measure \(([^()]*)(\)|$)/
const UNMET_CHECK =
  /(missing |; )([\w.:#-]+) (failed|unavailable|unobserved|unclaimed)(?: \(([^()]*)(?:\)|$))?/g

function isUnmetStatus(status: string): status is UnmetItem['status'] {
  return Object.hasOwn(STATUS_WORDS, status)
}

/** What a reason lists as unmet: every item it was made from. */
type UnmetList = readonly Omit<UnmetItem, 'kind'>[]

/** `detail` is kept short, and an id cut in two would name another criterion. */
export function withWholeLastItem(detail: string, unmet: UnmetList): string {
  const items = unmet.map((item) => describeUnmet([item])).filter((item) => !detail.includes(item))
  for (const { index, 0: separator } of detail.matchAll(/missing |; /g)) {
    const start = index + separator.length
    const last = detail.slice(start)
    const whole = last === '' ? undefined : items.find((item) => item.startsWith(last))
    if (whole) {
      return `${detail.slice(0, start)}${whole}`
    }
  }
  return detail
}

/**
 * The host's reason, which gives each unmet check as its id, its status and what it said, in words
 * people know. What a command or a judge said itself stays as it is.
 */
function namedExplanationDetail(
  { detail, unmet }: { detail: string; unmet: UnmetList },
  { nameOf, rubricNamesOf, textOf }: NamedReason
): string {
  const named = withWholeLastItem(detail, unmet)
    .replace(
      UNMEASURED,
      (_all, said: string, end: string) =>
        `could not measure (${withReasonText(said, textOf, rubricNamesOf())}${end}`
    )
    .replace(UNMET_CHECK, (all, start: string, id: string, status: string, said?: string) => {
      const checkName = nameOf(id)
      const isCheck = checkName !== null || unmet.some((item) => item.id === id)
      if (!isUnmetStatus(status) || (!isCheck && said === undefined)) {
        return all
      }
      const shown =
        said === undefined
          ? null
          : checkReasonText(said, textOf, { nameOf: rubricNamesOf(id), checkName })
      return `${start}${isCheck ? `${checkName ?? id}: ${STATUS_WORDS[status]}` : `${id} ${status}`}${shown === null ? '' : ` (${shown})`}`
    })
  return withReasonText(named, textOf, rubricNamesOf())
}

/** A reason about the goal the loop has now, or without names when it is about an earlier one. */
export function currentReason(
  adaptive: AdaptiveLoopConfig | undefined,
  explanation: { detail: string; unmet: UnmetList },
  textOf: ReasonTextOf
): string {
  return namedExplanationDetail(explanation, {
    nameOf: (signalId) => observedSignalName(adaptive, { signalId }),
    rubricNamesOf: (signalId) => rubricNames(adaptive, { signalId }),
    textOf
  })
}

/**
 * The same for the reason of one iteration, whose own observations say what each id measured. A
 * check that never ran has none, and its id only means the same while the goal is unchanged.
 */
export function iterationReason(
  adaptive: AdaptiveLoopConfig | undefined,
  explanation: Pick<ObjectiveExplanation, 'detail' | 'unmet' | 'objectiveRevision'>,
  {
    observations,
    judgments
  }: {
    observations: readonly Parameters<typeof observedSignalName>[1][]
    judgments?: readonly JudgedNames[]
  },
  goalRevision: number | undefined,
  textOf: ReasonTextOf
): string {
  const isCurrentGoal = explanation.objectiveRevision === goalRevision
  return namedExplanationDetail(explanation, {
    nameOf: (id) => {
      const observation = observations.find(({ signalId }) => signalId === id)
      return observation || isCurrentGoal
        ? observedSignalName(adaptive, observation ?? { signalId: id })
        : null
    },
    rubricNamesOf: (signalId) =>
      rubricNames(isCurrentGoal ? adaptive : undefined, { signalId, judgments }),
    textOf
  })
}
