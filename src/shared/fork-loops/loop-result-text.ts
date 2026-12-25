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

const NAMED_REASON = /^([a-z_]+):(?:(check|checkpoint|host):)?(.+)$/

/** Why a result stands where it does, for the CLI and the host's errors; the UI translates the code. */
export function resultReasonText(reason: string, adaptive: AdaptiveLoopConfig): string {
  const fixed = FIXED_REASON_TEXT.get(reason)
  if (fixed) {
    return fixed
  }
  const [, code, subject, id = ''] = NAMED_REASON.exec(reason) ?? []
  if (code === 'dominated_by') {
    return `checkpoint ${id} is better`
  }
  const nameOf = (signalId: string): string =>
    observedSignalName(adaptive, { signalId }) ?? signalId
  if (subject === 'host') {
    return `${nameOf('metric')} wasn't measured often enough`
  }
  switch (code) {
    case 'constraint_failed':
      return `${nameOf(id)} failed`
    case 'constraint_unknown':
      return `${nameOf(id)} wasn't checked for this result`
    case 'limit_failed':
      return `${nameOf(id)} misses its limit`
    case 'limit_unknown':
      return `${nameOf(id)} may miss its limit`
    case 'metric_unknown':
      return `${nameOf(id)} wasn't measured`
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
