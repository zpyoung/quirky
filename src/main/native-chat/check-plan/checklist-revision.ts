// A checklist's revision: a digest of the list, then one for each thing said beside it. Those come
// and go with turns, so a row is only written again for what a reader doesn't have yet.

import type { CompletionClaim, VerificationChecklist } from '../../../shared/verification-checklist'
import { digestOf } from './check-policy'

type Beside = Pick<VerificationChecklist, 'claim' | 'correction'>

/** The part that says what the list itself holds, whatever became of a correction or a claim. */
function listRevision({ revision }: Pick<VerificationChecklist, 'revision'>): string {
  return revision.split('.')[0] ?? revision
}

function correctionDigest({ correction }: Beside): string | null {
  if (!correction) {
    return null
  }
  const { operationId, remaining, outcome, reason } = correction
  return digestOf({ operationId, remaining, outcome, reason }).slice(0, 8)
}

/** Leaves out which turn made it, so a turn that adds nothing claims the same. */
function claimed({ warnings, reported, observed, trace }: CompletionClaim): unknown {
  return [
    warnings.map(({ item, kind }) => [item, kind]),
    reported.map(({ item, said }) => [item, said]),
    observed.map(({ evidence, outcome }) => [evidence, outcome]),
    trace.state
  ]
}

function claimDigest({ claim }: Beside): string | null {
  return claim ? digestOf(claimed(claim)).slice(0, 8) : null
}

function revisionOf(checklist: VerificationChecklist): string {
  const { correction, claim } = checklist
  return [
    listRevision(checklist),
    ...(correction ? [correctionDigest(checklist)] : []),
    ...(claim ? [claimDigest(checklist)] : [])
  ].join('.')
}

/** `checklist` with something said beside it, and the revision that says so. */
export function saidBeside(
  checklist: VerificationChecklist,
  beside: Beside
): VerificationChecklist {
  const said = { ...checklist, ...beside }
  return { ...said, revision: revisionOf(said) }
}

/** Whether `next` tells a reader of `shown` nothing new. A list that says the same keeps what an
 *  earlier turn's correction and claim came to. */
export function addsNothing(shown: VerificationChecklist, next: VerificationChecklist): boolean {
  if (shown.revision === next.revision) {
    return true
  }
  // A list in the middle of a correction has other items under the same first part.
  const settled = [shown, next].every((list) => list.revision === revisionOf(list))
  return (
    settled &&
    listRevision(shown) === listRevision(next) &&
    (!next.correction || correctionDigest(next) === correctionDigest(shown)) &&
    (!next.claim || claimDigest(next) === claimDigest(shown))
  )
}
