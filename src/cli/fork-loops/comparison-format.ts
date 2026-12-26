import type { ComparisonReason } from '../../packages/plugin-sdk/objective-comparison'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import { observedSignalName } from '../../shared/fork-loops/adaptive-signal-name'
import {
  isContender,
  type LoopCheckpointList,
  type LoopCheckpointView,
  type LoopComparedMeasure,
  type LoopComparedResult,
  type LoopResultComparison
} from '../../shared/fork-loops/loop-checkpoint'
import { formatDollars } from '../../shared/fork-loops/loop-dollars'
import { loopReasonText, withReasonText } from '../../shared/fork-loops/loop-reason-text'
import { resultQuestionText, resultReasonText } from '../../shared/fork-loops/loop-result-text'

type NameOf = (metricId: string) => string

const STANDING_TEXT: Record<LoopComparedResult['standing'], string> = {
  frontier: 'kept',
  inconclusive: 'kept, partly unknown',
  dominated: 'excluded',
  infeasible: 'excluded',
  withdrawn: 'excluded',
  'not-comparable': 'not comparable',
  unreadable: 'not comparable'
}

/** A result nobody can choose is out, as it is for the host and on the desktop. */
function standingText(result: LoopComparedResult): string {
  return result.standing === 'inconclusive' && !isContender(result)
    ? 'excluded'
    : STANDING_TEXT[result.standing]
}

type SelectionReason = Extract<LoopResultComparison['selection'], { kind: 'selected' }>['reason']

const SELECTED_TEXT: Record<SelectionReason, string> = {
  user_choice: 'you chose it',
  only_candidate: 'it is the only result left',
  configured_order: 'it comes first in your order',
  equivalent: 'the results left are equal'
}

function formatMeasure(name: string, unit: string, measure: LoopComparedMeasure): string {
  const { value, low, high, readings, needed, reason } = measure
  if (value === null) {
    return `${name} not measured${reason === null ? '' : `: ${withReasonText(reason, loopReasonText)}`}`
  }
  const range =
    low === null || high === null || low === high
      ? `, ${readings} of ${needed} readings`
      : ` (${low} to ${high})`
  return `${name} ${value} ${unit}${range}`
}

function formatSpending(view: LoopCheckpointView | undefined, isKnown: boolean): string {
  const spent = view?.cost.costUsd ?? null
  return spent === null
    ? 'loop cost unknown'
    : `${isKnown ? '' : 'at least '}${formatDollars(spent)} so far`
}

function formatReasons(
  { dominatedBy, measures, reasons }: LoopComparedResult,
  adaptive: AdaptiveLoopConfig,
  nameOf: NameOf
): string[] {
  const isShown = ({ code, subject }: ComparisonReason): boolean =>
    code === 'dominated_by' ||
    (code === 'metric_unknown' && subject !== null && measures[subject]?.value === null)
  return [
    ...dominatedBy.map(
      ({ checkpoint, better }) =>
        `checkpoint ${checkpoint} is at least as good on everything and better on ${better.map(nameOf).join(', ')}`
    ),
    ...reasons
      .filter((reason) => !isShown(reason))
      .map((reason) => resultReasonText(reason, adaptive))
  ]
}

function formatSelection({ selection }: LoopResultComparison, loopId: string): string[] {
  switch (selection.kind) {
    case 'selected':
      return [
        `Preferred: checkpoint ${selection.checkpoint}, because ${SELECTED_TEXT[selection.reason]}.`
      ]
    case 'none':
      return ['No result can be chosen. The reasons are above.']
    case 'ask': {
      const { options, reason } = selection
      const question = resultQuestionText({ reason, options: options.length })
      return options.length === 0
        ? [question]
        : [
            question,
            `Options: ${options.join(', ')}. Choose with: quirky loop choose ${loopId} <checkpoint>`
          ]
    }
  }
}

/** Every result against the others, and what is left to decide. */
export function formatResultComparison(
  comparison: LoopResultComparison,
  { checkpoints }: Pick<LoopCheckpointList, 'checkpoints'>,
  { loopId, adaptive }: { loopId: string; adaptive: AdaptiveLoopConfig }
): string {
  const nameOf: NameOf = (signalId) => observedSignalName(adaptive, { signalId }) ?? signalId
  const views = new Map(checkpoints.map((view) => [view.reference.checkpoint, view]))
  const compared = comparison.metrics
    .map(
      ({ id, direction }) =>
        `${nameOf(id)} (${direction === 'increase' ? 'higher' : 'lower'} is better)`
    )
    .join(', ')
  const { selection } = comparison
  const isPreferred = ({ checkpoint }: LoopComparedResult): boolean =>
    selection.kind === 'selected' && selection.checkpoint === checkpoint
  return [
    `Compared on ${compared}`,
    ...comparison.results.map((result) =>
      [
        `${result.checkpoint}`,
        isPreferred(result) ? 'preferred' : standingText(result),
        ...comparison.metrics.flatMap(({ id, unit }) => {
          const measure = result.measures[id]
          return measure ? [formatMeasure(nameOf(id), unit, measure)] : []
        }),
        formatSpending(views.get(result.checkpoint), result.spendingIsKnown),
        ...formatReasons(result, adaptive, nameOf)
      ].join('  ')
    ),
    ...formatSelection(comparison, loopId)
  ].join('\n')
}

/** What a choice did, for the checkpoint number the person typed; null clears. */
export function formatChoice(
  requested: number | null,
  { comparison }: Pick<LoopCheckpointList, 'comparison'>
): string {
  if (requested === null) {
    return 'Your choice was cleared. Nothing was restored.'
  }
  const chosen = comparison?.choice?.checkpoint ?? requested
  return [
    ...(chosen === requested
      ? []
      : [`Checkpoint ${requested}'s files were measured again as checkpoint ${chosen}.`]),
    `Checkpoint ${chosen} is your preferred result. Its files are kept. Nothing was restored.`
  ].join('\n')
}
