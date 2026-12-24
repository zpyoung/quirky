import {
  AVATAR_BATCH_WINDOW_MS,
  isAvatarItemKind,
  type AvatarLogEntry,
  type AvatarSessionState,
  type InboxBatch,
  type InboxItem,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { unrefTimer } from './avatar-runtime-ports'
import type { AvatarStores } from './avatar-stores'

export const AVATAR_BATCH_ID_PREFIX = 'abat_'
const WOKEN_PRUNE_AT = 500
/** Your actions kept for the next wake; older ones drop so a quiet stretch stays one small batch. */
export const AVATAR_PENDING_USER_ACTIONS_MAX = 20

const OPEN_STATES: readonly InboxItemState[] = ['direct', 'held', 'batched', 'delivered-direct']

/**
 * `avatar.state`: the session, every open item that needs judgment, and how many of them are
 * with you rather than the avatar. Held items are still the avatar's; informational ones never
 * need you, and kinds only Needs you records are not the avatar's to see.
 */
export function readAvatarState(
  session: AvatarSessionState,
  inbox: Pick<AvatarStores['inbox'], 'listByState'>
): { session: AvatarSessionState; needsYou: number; items: InboxItem[] } {
  const items = inbox
    .listByState(OPEN_STATES)
    .filter((item) => !item.informational && isAvatarItemKind(item.kind))
  return {
    session,
    needsYou: items.filter((item) => item.state !== 'held').length,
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

  /** A held item from the local hold or a remote mirror. Anything not held is ignored. */
  add(item: InboxItem): void {
    if (
      item.state !== 'held' ||
      item.informational ||
      this.woken.has(item.id) ||
      this.pendingItemIds.includes(item.id)
    ) {
      return
    }
    this.pendingItemIds.push(item.id)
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
    if (this.pendingUserActions.length > AVATAR_PENDING_USER_ACTIONS_MAX) {
      this.pendingUserActions.splice(
        0,
        this.pendingUserActions.length - AVATAR_PENDING_USER_ACTIONS_MAX
      )
    }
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
