import { translate } from '@/i18n/i18n'
import type { ComparisonReason } from '../../../../packages/plugin-sdk/objective-comparison'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import { observedSignalName } from '../../../../shared/fork-loops/adaptive-signal-name'
import type {
  LoopCheckpointView,
  LoopComparedMeasure,
  LoopResultComparison
} from '../../../../shared/fork-loops/loop-checkpoint'
import { formatDollars } from '../../../../shared/fork-loops/loop-dollars'
import { comparisonReasonKey, reasonSignalId } from '../../../../shared/fork-loops/loop-result-text'

type Selection = LoopResultComparison['selection']

export function resultsTooOldText(): string {
  return translate(
    'fork.loops.adaptive.results.tooOld',
    "This host's Quirky version can't compare results. Update Quirky on the host."
  )
}

export function resultName(checkpoint: number): string {
  return translate('fork.loops.adaptive.results.checkpoint', 'Checkpoint {{checkpoint}}', {
    checkpoint
  })
}

export function resultNames(checkpoints: readonly number[]): string {
  return checkpoints.map(resultName).join(', ')
}

export function measuredName(adaptive: AdaptiveLoopConfig, signalId: string): string {
  return observedSignalName(adaptive, { signalId }) ?? signalId
}

export function measureText(
  { value, low, high, readings, needed }: LoopComparedMeasure,
  unit: string
): string {
  if (value === null) {
    return translate('fork.loops.adaptive.results.notMeasured', 'Not measured')
  }
  return low === null || high === null || low === high
    ? translate(
        'fork.loops.adaptive.results.tooFew',
        '{{value}} {{unit}}, {{taken}} of {{needed}} readings',
        { value, unit, taken: readings, needed }
      )
    : translate(
        'fork.loops.adaptive.results.range',
        '{{value}} {{unit}} ({{low}} to {{high}}), {{taken}} of {{needed}} readings',
        { value, unit, low, high, taken: readings, needed }
      )
}

export function spendingText(
  view: Pick<LoopCheckpointView, 'cost'> | undefined,
  isKnown: boolean
): string {
  const spent = view?.cost.costUsd ?? null
  if (spent === null) {
    return translate('fork.loops.adaptive.results.spentUnknown', 'Loop cost so far: unknown')
  }
  const amount = formatDollars(spent)
  return isKnown
    ? translate('fork.loops.adaptive.results.spent', 'Loop cost so far: {{amount}}', { amount })
    : translate(
        'fork.loops.adaptive.results.spentAtLeast',
        'Loop cost so far: at least {{amount}}',
        { amount }
      )
}

export function preferredText(reason: Extract<Selection, { kind: 'selected' }>['reason']): string {
  switch (reason) {
    case 'user_choice':
      return translate('fork.loops.adaptive.results.why.user_choice', 'You chose this.')
    case 'only_candidate':
      return translate(
        'fork.loops.adaptive.results.why.only_candidate',
        'It is the only result left.'
      )
    case 'configured_order':
      return translate(
        'fork.loops.adaptive.results.why.configured_order',
        'It comes first in your order.'
      )
    case 'equivalent':
      return translate('fork.loops.adaptive.results.why.equivalent', 'The results left are equal.')
  }
}

/** What is left for the person to decide; null when a result is already preferred. */
export function questionText(selection: Selection): string | null {
  if (selection.kind === 'selected') {
    return null
  }
  if (selection.kind === 'none') {
    return translate(
      'fork.loops.adaptive.results.none',
      'No result can be chosen. The reasons are below.'
    )
  }
  const count = selection.options.length
  switch (selection.reason) {
    case 'choice_no_longer_valid':
      return count === 0
        ? translate(
            'fork.loops.adaptive.results.askInvalidNone',
            'Your earlier choice no longer qualifies, and no other result does.'
          )
        : translate(
            'fork.loops.adaptive.results.askInvalid',
            'Your earlier choice no longer qualifies. Choose again.'
          )
    case 'order_unresolved':
      return translate(
        'fork.loops.adaptive.results.askOrder',
        "Your order can't settle this, because values overlap or weren't measured."
      )
    case 'choice_not_authorized':
      return count === 1
        ? translate(
            'fork.loops.adaptive.results.ask_one',
            "1 result is left, but part of it wasn't measured. Choose it, or leave the question open."
          )
        : translate(
            'fork.loops.adaptive.results.ask_other',
            '{{count}} results each do better on something. Choose the one you prefer.',
            { count }
          )
  }
}

function fixedReasonText(reason: ComparisonReason): string | null {
  switch (comparisonReasonKey(reason)) {
    case 'constraint_failed:host:protected-paths':
      return translate(
        'fork.loops.adaptive.results.reason.protected',
        'It touched protected files.'
      )
    case 'constraint_unknown:host:protected-paths':
      return translate(
        'fork.loops.adaptive.results.reason.protectedUnknown',
        "Protected files weren't checked."
      )
    case 'constraint_unknown:host:workspace':
      return translate(
        'fork.loops.adaptive.results.reason.workspace',
        "Its files couldn't be identified."
      )
    case 'constraint_unknown:host:attempt':
      return translate(
        'fork.loops.adaptive.results.reason.unfinished',
        "Its last attempt didn't finish."
      )
    case 'basis_mismatch:objective':
      return translate(
        'fork.loops.adaptive.results.reason.objective',
        'It was measured differently from the goal you have now.'
      )
    case 'basis_mismatch:environment':
      return translate(
        'fork.loops.adaptive.results.reason.environment',
        'It was measured on a different system.'
      )
    case 'basis_unknown:environment':
      return translate(
        'fork.loops.adaptive.results.reason.environmentUnknown',
        "The system it was measured on wasn't recorded."
      )
    case 'withdrawn:result_withdrawn':
      return translate(
        'fork.loops.adaptive.results.reason.result_withdrawn',
        "It was restored, but its result wasn't reproduced."
      )
    case 'withdrawn:files_released':
      return translate(
        'fork.loops.adaptive.results.reason.files_released',
        'Its files are no longer kept.'
      )
    case 'withdrawn:files_missing':
      return translate(
        'fork.loops.adaptive.results.reason.files_missing',
        'Its saved files are missing.'
      )
    case 'withdrawn:files_incomplete':
      return translate(
        'fork.loops.adaptive.results.reason.files_incomplete',
        'Not all its files could be saved.'
      )
    case 'tolerance_cycle':
      return translate(
        'fork.loops.adaptive.results.reason.tolerance_cycle',
        'It and others each beat one another, so all are kept.'
      )
    default:
      return null
  }
}

export function dominatedText(checkpoint: number, metrics: string): string {
  return translate(
    'fork.loops.adaptive.results.reason.dominated_by',
    '{{checkpoint}} is at least as good on everything and better on {{metrics}}.',
    { checkpoint: resultName(checkpoint), metrics }
  )
}

/** Says the same as `resultReasonText`, which the CLI prints; a new code reads as unknown. */
export function reasonText(reason: ComparisonReason, adaptive: AdaptiveLoopConfig): string {
  const fixed = fixedReasonText(reason)
  if (fixed !== null) {
    return fixed
  }
  const name = measuredName(adaptive, reasonSignalId(reason))
  if (reason.subject?.startsWith('host:')) {
    return translate(
      'fork.loops.adaptive.results.reason.measured',
      "{{name}} wasn't measured often enough.",
      { name }
    )
  }
  switch (reason.code) {
    case 'limit_failed':
      return translate(
        'fork.loops.adaptive.results.reason.limit_failed',
        '{{name}} misses its limit.',
        { name }
      )
    case 'limit_unknown':
      return translate(
        'fork.loops.adaptive.results.reason.limit_unknown',
        '{{name}} may miss its limit.',
        { name }
      )
    case 'constraint_failed':
      return translate('fork.loops.adaptive.results.reason.constraint_failed', '{{name}} failed.', {
        name
      })
    case 'constraint_unknown':
      return translate(
        'fork.loops.adaptive.results.reason.constraint_unknown',
        "{{name}} wasn't checked for this result.",
        { name }
      )
    case 'metric_unknown':
      return translate(
        'fork.loops.adaptive.results.reason.metric_unknown',
        "{{name}} wasn't measured.",
        { name }
      )
    default:
      return translate(
        'fork.loops.adaptive.results.reason.other',
        "Quirky couldn't compare this result."
      )
  }
}
