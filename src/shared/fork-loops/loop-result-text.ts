import type { ComparisonReason } from '../../packages/plugin-sdk/objective-comparison'
import type { AdaptiveLoopConfig } from './adaptive-objective'
import { observedSignalName } from './adaptive-signal-name'
import type { LoopResultQuestion } from './loop-checkpoint'

/** Reasons that name nothing the goal defines. */
const FIXED_REASON_TEXT = new Map([
  ['constraint_failed:host:protected-paths', 'it touched protected files'],
  ['constraint_unknown:host:protected-paths', 'protected files were not checked'],
  ['constraint_unknown:host:workspace', "its files couldn't be identified"],
  ['constraint_unknown:host:attempt', "its last attempt didn't finish"],
  ['basis_mismatch:objective', 'it was measured differently from the goal you have now'],
  ['basis_mismatch:environment', 'it was measured on a different system'],
  ['basis_unknown:environment', "the system it was measured on wasn't recorded"],
  ['withdrawn:result_withdrawn', "it was restored, but its result wasn't reproduced"],
  ['withdrawn:files_released', 'its files are no longer kept'],
  ['withdrawn:files_missing', 'its saved files are missing'],
  ['withdrawn:files_incomplete', 'not all its files could be saved'],
  ['tolerance_cycle', 'it and others each beat one another, so all are kept']
])

const CHECKPOINT_PREFIX = 'checkpoint:'

/** One key for a reason and what it is about, to look up its own wording. */
export function comparisonReasonKey({ code, subject }: ComparisonReason): string {
  return subject === null ? code : `${code}:${subject}`
}

/** The goal's own ID for what a reason is about; the metric for a rule the host adds. */
export function reasonSignalId({ subject }: ComparisonReason): string {
  return subject === null || subject.startsWith('host:') ? 'metric' : subject.replace(/^check:/, '')
}

/** Why a result stands where it does, for the CLI and the host's errors; the UI translates the code. */
export function resultReasonText(reason: ComparisonReason, adaptive: AdaptiveLoopConfig): string {
  const fixed = FIXED_REASON_TEXT.get(comparisonReasonKey(reason))
  if (fixed) {
    return fixed
  }
  const signalId = reasonSignalId(reason)
  const name = observedSignalName(adaptive, { signalId }) ?? signalId
  if (reason.subject?.startsWith('host:')) {
    return `${name} wasn't measured often enough`
  }
  switch (reason.code) {
    case 'dominated_by':
      return `checkpoint ${reason.subject?.replace(CHECKPOINT_PREFIX, '')} is better`
    case 'constraint_failed':
      return `${name} failed`
    case 'constraint_unknown':
      return `${name} wasn't checked for this result`
    case 'limit_failed':
      return `${name} misses its limit`
    case 'limit_unknown':
      return `${name} may miss its limit`
    case 'metric_unknown':
      return `${name} wasn't measured`
    default:
      return "Quirky couldn't compare it"
  }
}

export function resultQuestionText({ reason, options }: LoopResultQuestion): string {
  switch (reason) {
    case 'choice_no_longer_valid':
      return options === 0
        ? 'Your earlier choice no longer qualifies, and no other result does.'
        : 'Your earlier choice no longer qualifies. Choose again.'
    case 'order_unresolved':
      return "Your order can't settle which result to prefer, because values overlap or weren't measured."
    case 'choice_not_authorized':
      return options === 1
        ? "1 result is left, but part of it wasn't measured. Choose it, or leave the question open."
        : `${options} results each do better on something. Choose the one you prefer.`
  }
}
