import type { InboxItem, InboxItemState } from '../../shared/avatar/avatar-types'
import type { NeedsYouResolution } from '../../shared/needs-you/needs-you-types'
import type { AvatarStores } from './avatar-stores'

/** The hold's deadline or lease end can move a claimed item between these while its action runs. */
export const ANSWERABLE_STATES: readonly InboxItemState[] = [
  'direct',
  'held',
  'batched',
  'delivered-direct'
]

/**
 * A standing resolution is this answer's claim only when the Needs you ledger took it for
 * `needsYou.answer`, which stamps the surface the answer came from. Any other standing
 * resolution (a rule's, a cancel's, another answer's) means someone else is already acting.
 */
export function isLedgerAnswerClaim(item: InboxItem): boolean {
  return (
    item.resolution?.by === 'you' &&
    item.resolution.reason === 'answered' &&
    item.resolution.surface !== undefined
  )
}

/**
 * Takes an open item before its action runs, so a user answer and an avatar settlement cannot
 * both act on it. The first claim wins; the transition runs in one transaction.
 */
export function claimItem(
  stores: AvatarStores,
  itemId: string,
  from: readonly InboxItemState[],
  resolution: NeedsYouResolution
): boolean {
  let won = false
  stores.inbox.transition([itemId], from, (current) => {
    if ((current.resolution ?? null) !== null) {
      return current
    }
    won = true
    return { ...current, resolution }
  })
  return won
}

/**
 * Gives back a claim whose action failed, so the item can be answered or settled again. Matches
 * the item in any open state because the hold may have delivered it directly meanwhile.
 */
export function releaseClaim(
  stores: AvatarStores,
  itemId: string,
  resolution: NeedsYouResolution
): void {
  stores.inbox.transition([itemId], ANSWERABLE_STATES, (current) =>
    current.resolution?.by === resolution.by && current.resolution.at === resolution.at
      ? { ...current, resolution: null }
      : current
  )
}
