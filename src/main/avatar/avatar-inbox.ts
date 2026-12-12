import {
  AVATAR_BATCH_WINDOW_MS,
  type AvatarLogEntry,
  type AvatarSessionState,
  type InboxBatch,
  type InboxItem,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import { countNeedsYou, needsYouItemView } from '../../shared/needs-you/needs-you-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { unrefTimer } from './avatar-runtime-ports'
import type { AvatarStores } from './avatar-stores'

export const AVATAR_BATCH_ID_PREFIX = 'abat_'
const WOKEN_PRUNE_AT = 500

const OPEN_STATES: readonly InboxItemState[] = ['direct', 'held', 'batched', 'delivered-direct']

/**
 * `avatar.state`: the session, every open item on either surface with its shared stable id, and
 * how many of them count as with you under the Needs you semantics (blocking, not held, never
 * updates). Informational and Needs-you-only kinds stay visible here; they simply do not wake
 * the avatar, and held items are shown without counting.
 */
export function readAvatarState(
  session: AvatarSessionState,
  inbox: Pick<AvatarStores['inbox'], 'listByState'>
): { session: AvatarSessionState; needsYou: number; items: InboxItem[] } {
  const items = inbox.listByState(OPEN_STATES)
  return {
    session,
    needsYou: countNeedsYou(items.map((item) => needsYouItemView(item))),
    items
  }
}

/** The batch at send time: only items still held, or null when nothing is left to send (SC-17). */
export function freshenInboxBatch(
  batch: InboxBatch,
  inbox: Pick<AvatarStores['inbox'], 'get'>
): InboxBatch | null {
  const items = batch.items
    .map((item) => inbox.get(item.id))
    .filter((item): item is InboxItem => item?.state === 'held')
  if (items.length === 0 && batch.userActions.length === 0) {
    return null
  }
  return { ...batch, items }
}

export type AvatarInboxDeps = {
  stores: Pick<AvatarStores, 'inbox'>
  /** Hands a batch to the session; false when the avatar is down and nothing was queued. */
  wake(batch: InboxBatch): boolean
  now?: () => number
  setTimer?: (run: () => void, delayMs: number) => () => void
}

/**
 * Collects held items from this host's hold and every mirrored paired host, and wakes the avatar
 * with one batch per window. The window opens with the first item not yet woken and lasts
 * `AVATAR_BATCH_WINDOW_MS`; a blocked item closes it at once. Your actions on the avatar's targets
 * ride the next wake and never open a window themselves.
 */
export class AvatarInbox {
  private pendingItemIds: string[] = []
  private pendingUserActions: AvatarLogEntry[] = []
  private readonly woken = new Set<string>()
  private openedAt: number | null = null
  private cancelWindow: (() => void) | null = null

  constructor(private readonly deps: AvatarInboxDeps) {}

  /**
   * A held item from the local hold or a remote mirror. Anything not held is ignored, so
   * informational, `direct` and `delivered-direct` items stay visible without waking again.
   * An item already pending whose window was cancelled (a disable) reopens a window here.
   */
  add(item: InboxItem): void {
    if (item.state !== 'held' || item.informational || this.woken.has(item.id)) {
      return
    }
    if (!this.pendingItemIds.includes(item.id)) {
      this.pendingItemIds.push(item.id)
    }
    if (item.blocked) {
      this.flushNow()
      return
    }
    if (this.cancelWindow === null) {
      this.openedAt = this.now()
      this.cancelWindow = (this.deps.setTimer ?? unrefTimer)(
        () => this.flushNow(),
        AVATAR_BATCH_WINDOW_MS
      )
    }
  }

  /** A `user-acted` entry; it goes out with the next batch. */
  addUserAction(entry: AvatarLogEntry): void {
    this.pendingUserActions.push(entry)
  }

  /** Closes the window: wakes with every pending item still held, or drops them if none are. */
  flushNow(): void {
    this.cancelWindow?.()
    this.cancelWindow = null
    const items = this.pendingItemIds
      .map((id) => this.deps.stores.inbox.get(id))
      .filter((item): item is InboxItem => item?.state === 'held')
    const openedAt = this.openedAt ?? this.now()
    this.pendingItemIds = []
    this.openedAt = null
    if (items.length === 0) {
      return
    }
    const batch: InboxBatch = {
      batchId: createTimeOrderedId(AVATAR_BATCH_ID_PREFIX, this.now()),
      items,
      userActions: this.pendingUserActions,
      openedAt
    }
    // a down avatar has no lease, so its holds deliver these items to you directly
    if (!this.deps.wake(batch)) {
      return
    }
    this.pendingUserActions = []
    for (const item of items) {
      this.woken.add(item.id)
    }
    if (this.woken.size > WOKEN_PRUNE_AT) {
      this.pruneWoken()
    }
  }

  dispose(): void {
    this.cancelWindow?.()
    this.cancelWindow = null
  }

  /** Forgets woken items that left `held`; only a held one could be offered again. */
  private pruneWoken(): void {
    for (const id of this.woken) {
      if (this.deps.stores.inbox.get(id)?.state !== 'held') {
        this.woken.delete(id)
      }
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}
