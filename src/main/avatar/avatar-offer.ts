import type { InboxItemInput, InboxItemKind } from '../../shared/avatar/avatar-types'
import { botWorkerAsks } from '../bots/bot-worker-ask-binding'
import { getNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { getAvatarHold } from './avatar-hold'

function warn(action: string, error: unknown): void {
  console.warn(`[avatar] could not ${action}`, error)
}

/**
 * Records an item in this host's ledger before its source notifies; judgment kinds go to the
 * avatar's hold through it. `held` means the source skips its notification; `direct` means it
 * notifies exactly as it would without an avatar. No ledger or hold, or a failing one, always
 * answers `direct`, so no notification is ever lost to the avatar.
 */
export function offerToAvatar(input: InboxItemInput): 'held' | 'direct' {
  try {
    const ledger = getNeedsYouLedger()
    return ledger === null ? (getAvatarHold()?.offer(input) ?? 'direct') : ledger.record(input)
  } catch (error) {
    warn('offer an item', error)
    return 'direct'
  }
}

/** True when this host's hold, or the inbox mirroring a paired host here, holds the item. */
export function isHeldByAvatar(holdKey: string): boolean {
  try {
    return botWorkerAsks()?.holds(holdKey) === true || (getAvatarHold()?.isHeld(holdKey) ?? false)
  } catch (error) {
    warn('read a hold', error)
    return false
  }
}

/** True while an offer here would be held: a hold exists and the avatar's lease on it is live. */
export function isAvatarPresent(): boolean {
  try {
    return (getAvatarHold()?.liveLease() ?? null) !== null
  } catch (error) {
    warn('read avatar presence', error)
    return false
  }
}

/** The item was answered or ended at its source, so its open item becomes `resolved`. */
export function resolveAvatarItem(holdKey: string): void {
  try {
    const ledger = getNeedsYouLedger()
    if (ledger === null) {
      getAvatarHold()?.resolveHoldKey(holdKey)
    } else {
      ledger.resolve(holdKey)
    }
  } catch (error) {
    warn('resolve an item', error)
  }
}

/** True when this host's open item under `holdKey` was recorded before `atMs`. */
export function hasAvatarItemOlderThan(holdKey: string, atMs: number): boolean {
  try {
    const item = getNeedsYouLedger()?.openItemForHoldKey(holdKey)
    return item !== null && item !== undefined && item.createdAt < atMs
  } catch (error) {
    warn('read an item', error)
    return false
  }
}

/** True when this host's open item under `holdKey` offers no option to choose. */
export function hasAvatarItemWithoutOptions(holdKey: string): boolean {
  try {
    const item = getNeedsYouLedger()?.openItemForHoldKey(holdKey)
    return item !== null && item !== undefined && (item.answerOptions?.length ?? 0) === 0
  } catch (error) {
    warn('read an item', error)
    return false
  }
}

/** Ends an open item that belongs to an earlier wait than the one starting at `atMs`. */
export function resolveAvatarItemOlderThan(holdKey: string, atMs: number): void {
  if (hasAvatarItemOlderThan(holdKey, atMs)) {
    resolveAvatarItem(holdKey)
  }
}

/** Every open item whose key `matches` is resolved, for a source deleted with its items. */
export function resolveAvatarItemsWhere(
  matches: (holdKey: string, kind: InboxItemKind) => boolean
): void {
  try {
    const ledger = getNeedsYouLedger()
    if (ledger === null) {
      getAvatarHold()?.resolveHoldKeysWhere(matches)
    } else {
      ledger.resolveWhere(matches)
    }
  } catch (error) {
    warn('resolve items', error)
  }
}
