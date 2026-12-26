import type { VerificationItem } from '../../../shared/verification-checklist'
import type { OwnershipReview } from './ownership-review'
import type { OwnershipState } from './ownership-state'
import { decisionItem, unreadableItem, unreadChangeItem } from './ownership-words'

/** The plugin has nothing to say here, so nothing it required earlier holds either. */
const NOTHING_MAPPED: ReadonlySet<string> = new Set(['no_map', 'scope_denied'])

/** The decisions that hold the work, or no longer do. `failure` says why the files, once read, could
 *  not be looked up. */
export function decisionItems(
  { required, enforces }: OwnershipState['now'],
  review: OwnershipReview | null,
  { isRead, failure, isWorking }: { isRead: boolean; failure: string | null; isWorking: boolean }
): VerificationItem[] {
  if (failure !== null && NOTHING_MAPPED.has(failure)) {
    return []
  }
  if (!isRead || !review || failure !== null) {
    // The files may be of an area nobody has looked up yet. A running agent isn't done with them.
    const mayRequireMore = enforces !== false && (isRead || !isWorking)
    return required.length === 0 && mayRequireMore
      ? [unreadChangeItem(isRead ? 'owners' : 'being read')]
      : required.map((domain) => unreadableItem(domain, !isRead))
  }
  const enforced = review.domains.filter((domain) => domain.enforced)
  return review.unverified === null
    ? enforced.map(decisionItem)
    : enforced.length > 0
      ? enforced.map((domain) => unreadableItem(domain, false))
      : review.held
        ? [unreadChangeItem('files')]
        : []
}
