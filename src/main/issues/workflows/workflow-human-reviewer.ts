import type { RpcContext } from '../../runtime/rpc/core'
import { hasUserTransportProvenance } from '../../runtime/rpc/user-transport-provenance'
import type { IssueActor } from '../../../shared/issues/issue-types'

/** A person at the desktop or on their paired phone, proven by the transport and nothing else. */
export type HumanReviewer = {
  readonly human: true
  readonly actor: IssueActor
  readonly surface: 'desktop' | 'phone'
}

/** Thrown when a caller that is not a person tries to decide a proposed revision. */
export class CallerNotAllowedError extends Error {
  readonly code = 'caller_not_allowed'

  constructor() {
    super('Only a person can decide a proposed workflow revision.')
    this.name = 'CallerNotAllowedError'
  }
}

const issued = new WeakSet<object>()

/**
 * The only way to get a `HumanReviewer`. Requires the transport to prove a person is calling, so
 * an agent's CLI or a runtime-paired client is refused, whatever its params claim.
 */
export function humanReviewerFrom(
  context: Pick<RpcContext, 'caller' | 'clientKind'>
): HumanReviewer {
  if (!hasUserTransportProvenance(context.caller, context.clientKind)) {
    throw new CallerNotAllowedError()
  }
  const reviewer: HumanReviewer = {
    human: true,
    actor: { kind: 'human' },
    surface: context.caller?.kind === 'desktop' ? 'desktop' : 'phone'
  }
  Object.freeze(reviewer)
  issued.add(reviewer)
  return reviewer
}

/** Whether `humanReviewerFrom` built this reviewer; an object literal that merely looks like one is not. */
export function isIssuedReviewer(reviewer: HumanReviewer): boolean {
  return issued.has(reviewer)
}
