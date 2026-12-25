// What stands between a finished turn and its checks. It names what the check plan already judged,
// so nothing here can pass a check or clear a warning.

import type {
  CompletionClaim,
  CompletionWarning,
  CompletionWarningKind,
  VerificationItem
} from '../../../shared/verification-checklist'

type Statement = Pick<CompletionClaim, 'reported'> & {
  /** Null while the turn that would claim something hasn't ended. */
  id: string | null
  /** The items that had passed when it was made, on files that have changed since. */
  passedBefore?: readonly string[]
}

/** There could be a result for these inputs, and there is none. */
const NO_RESULT: ReadonlySet<string | null> = new Set([
  'not_run',
  'runs_in_ci',
  'ci_check_missing',
  'ending_unknown',
  'host_restarted',
  'lock_busy'
])
/** A requirement otherwise only repeats what the checks tied to it say. */
const REQUIREMENT_GAPS: ReadonlySet<string | null> = new Set([
  'no_check_mapped',
  'mapped_check_missing'
])

function kindOf(
  { kind, status, reason }: VerificationItem,
  said: CompletionClaim['reported'][number]['said'] | undefined,
  hadPassed: boolean
): CompletionWarningKind | null {
  if (status === 'passed' || (kind === 'requirement' && !REQUIREMENT_GAPS.has(reason))) {
    return null
  }
  switch (status) {
    case 'failed':
      // A failure on other files, such as those an undo brought back, is none of this claim's.
      if (hadPassed) {
        return 'stale'
      }
      // An agent that said so itself contradicts nothing, but its work still isn't shown to hold.
      return said === 'failed' ? 'unsupported' : 'contradicted'
    case 'stale':
      return 'stale'
    case 'pending':
      return 'pending'
    case 'canceled':
      return 'missing'
    case 'skipped':
      return 'unsupported'
    case 'unavailable':
    case 'unverified':
      return NO_RESULT.has(reason) ? 'missing' : 'unsupported'
  }
}

export function claimWarnings(
  { id, reported, passedBefore = [] }: Statement,
  items: readonly VerificationItem[]
): CompletionWarning[] {
  return items.flatMap((item) => {
    const own = reported.find((each) => each.item === item.id)
    const kind = kindOf(item, own?.said, passedBefore.includes(item.id))
    if (!kind) {
      return []
    }
    const evidence = item.evidence.map((each) => each.id)
    const isVerdict = item.status === 'failed'
    return [
      {
        item: item.id,
        kind,
        reported: [...(id === null ? [] : [id]), ...(own ? [own.evidence] : [])],
        observed: isVerdict ? [] : evidence,
        verified: isVerdict ? evidence : []
      }
    ]
  })
}
