import {
  AVATAR_BATCH_WINDOW_MS,
  isAvatarItemKind,
  type AvatarLogEntry,
  type AvatarSessionState,
  type InboxBatch,
  type InboxItem,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import { splitWorktreeId } from '../../shared/worktree/id'
import { createTimeOrderedId } from '../time-ordered-id'
import { unrefTimer } from './avatar-runtime-ports'
import type { AvatarStores } from './avatar-stores'

export const AVATAR_BATCH_ID_PREFIX = 'abat_'
const WOKEN_PRUNE_AT = 500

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

/** Marks durably queued items so collection replay cannot enqueue them again after a restart. */
export function markInboxBatchQueued(
  batch: InboxBatch,
  inbox: Pick<AvatarStores['inbox'], 'transition'>
): void {
  if (!batch.batchId.startsWith(AVATAR_BATCH_ID_PREFIX)) {
    return
  }
  inbox.transition(
    batch.items.map((item) => item.id),
    ['held'],
    (item) => ({ ...item, batchId: batch.batchId })
  )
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
 * with one batch per host and repository (or folder project). Unplaced items wake alone.
 * The window opens with the first item not yet woken and lasts
 * `AVATAR_BATCH_WINDOW_MS`; a blocked item or a finished report closes it at once. Your actions
 * on the avatar's targets ride the next wake and never open a window themselves.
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
      item.batchId?.startsWith(AVATAR_BATCH_ID_PREFIX) ||
      this.woken.has(item.id) ||
      this.pendingItemIds.includes(item.id)
    ) {
      return
    }
    this.pendingItemIds.push(item.id)
    // a finished report is the next step of work the avatar handed out, so it never waits the window
    if (item.blocked || item.kind === 'finished') {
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

  /** Reoffers held items a restart left outside the runtime's durable wake queue. */
  resume(): void {
    for (const item of this.deps.stores.inbox.listByState(['held'])) {
      this.add(item)
    }
  }

  /** A `user-acted` entry; it goes out with the next batch. */
  addUserAction(entry: AvatarLogEntry): void {
    this.pendingUserActions.push(entry)
  }

  /** Closes the window, keeping each project's held items in a separate wake. */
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
    const projects = new Map<string, InboxItem[]>()
    for (const item of items) {
      const workspace = item.source.worktreeId ? splitWorktreeId(item.source.worktreeId) : null
      const repoId =
        workspace?.repoId ||
        item.source.repoId ||
        (item.source.kind === 'repo' ? item.source.id : null)
      const key = JSON.stringify([item.hostId, repoId || null, repoId ? null : item.id])
      const project = projects.get(key) ?? []
      project.push(item)
      projects.set(key, project)
    }
    const ordered = [...projects.values()].sort(
      (left, right) =>
        Number(right.some((item) => item.blocked)) - Number(left.some((item) => item.blocked))
    )
    for (const project of ordered) {
      const batch: InboxBatch = {
        batchId: createTimeOrderedId(AVATAR_BATCH_ID_PREFIX, this.now()),
        items: project,
        userActions: this.pendingUserActions,
        openedAt
      }
      if (!this.deps.wake(batch)) {
        continue
      }
      this.pendingUserActions = []
      for (const item of project) {
        this.woken.add(item.id)
      }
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
