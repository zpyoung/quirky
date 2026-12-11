import {
  AVATAR_BLOCKED_DEADLINE_MS,
  AVATAR_DELIVERY_DEADLINE_MS,
  AVATAR_ITEM_KIND_VALUES,
  AVATAR_ORIGINAL_TEXT_MAX,
  INBOX_ITEM_STATE_VALUES,
  type HoldReleaseOutcome,
  type InboxItem,
  type InboxItemInput,
  type InboxItemKind,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import { parseExecutionHostId } from '../../shared/execution-host'
import type { FleetEnvironmentTransport } from '../fork-heimdall/fleet-environment-transport'
import { holdKeyOf, parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import type { AvatarTrackedWork } from '../../shared/avatar/avatar-schema'
import { createTimeOrderedId } from '../time-ordered-id'
import type { AvatarHoldPort } from './avatar-gate-contract'

/**
 * The avatar's presence on this host: items are held for it until `expiresAt`. `holderDeviceId` is the paired device subject that took the
 * lease over `avatarInbox.presence`; only that device may renew, end or release under it. The
 * avatar host's own lease has none.
 */
export type AvatarPresenceLease = {
  avatarHostId: string
  expiresAt: number
  holderDeviceId?: string
  trackedWork?: readonly AvatarTrackedWork[]
}

/** Why a held item went to you directly instead of through the avatar. */
export type AvatarDirectDeliveryReason = 'deadline' | 'lease-end'

/** Where a host keeps its offered items and the lease, so both survive a restart. */
export type AvatarHoldPersistence = {
  save(item: InboxItem): InboxItem
  get(id: string): InboxItem | null
  findByHoldKey(holdKey: string, states: readonly InboxItemState[]): InboxItem | null
  listByState(states: readonly InboxItemState[]): InboxItem[]
  transition(
    ids: readonly string[],
    from: readonly InboxItemState[],
    change: (item: InboxItem) => InboxItem
  ): InboxItem[]
  deleteItems(ids: readonly string[]): void
  lease(): AvatarPresenceLease | null
  saveLease(lease: AvatarPresenceLease | null): void
}

/** Releases items mirrored from a paired host on that host, through its `avatarInbox.release`. */
export type AvatarHoldRemotePort = {
  release(
    hostId: string,
    remoteItemIds: string[],
    outcome: HoldReleaseOutcome
  ): Promise<{ itemId: string; state: InboxItemState | null }[]>
}

export type AvatarHoldDeps = {
  /** The host id this hold's own items carry; mirrored items carry their source host's id. */
  hostId: string
  persistence: AvatarHoldPersistence
  /**
   * Notifies you about an item already moved to `delivered-direct`, from its persisted notice.
   * Resolves false when nothing could be delivered yet, so the hold retries later.
   */
  deliver(item: InboxItem, reason: AvatarDirectDeliveryReason): Promise<boolean>
  /** True once the item was notified; a receipted item is never notified again. */
  hasReceipt(itemId: string): boolean
  remote?: AvatarHoldRemotePort
  pairedEnvironments?: Pick<FleetEnvironmentTransport, 'availability'>
  /** Hold keys of the workstream decision whose open ask is `askId`; the ask itself is held under them. */
  decisionHoldKeysForAsk?: (askId: string) => string[]
  now?: () => number
  setTimer?: (run: () => void, delayMs: number) => () => void
  warn?: (message: string, fields: Record<string, unknown>) => void
}

export type AvatarHoldListener = (item: InboxItem) => void
type AvatarHoldPurgeListener = (matches: (item: InboxItem) => boolean, removed: boolean) => void

const JUDGMENT_KINDS: ReadonlySet<InboxItemKind> = new Set(
  AVATAR_ITEM_KIND_VALUES.filter((kind) => kind !== 'reopened')
)

/** True for the kinds this hold keeps for the avatar; every other kind is recorded by the Needs you ledger alone. */
export function isJudgmentKind(kind: InboxItemKind): boolean {
  return JUDGMENT_KINDS.has(kind)
}
const OPEN_STATES: readonly InboxItemState[] = ['direct', 'held', 'batched', 'delivered-direct']
const HELD_STATES: readonly InboxItemState[] = ['held', 'batched']
const RELEASE_FROM: Record<HoldReleaseOutcome, readonly InboxItemState[]> = {
  delivered: ['held'],
  settled: ['held', 'batched'],
  'resolved-elsewhere': OPEN_STATES
}
const RELEASE_TO: Record<HoldReleaseOutcome, InboxItemState> = {
  delivered: 'batched',
  settled: 'settled',
  'resolved-elsewhere': 'resolved'
}
const DELIVERY_RETRY_MS = 30_000

function defaultSetTimer(run: () => void, delayMs: number): () => void {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

/**
 * One host's hold. While the avatar's presence lease is live, judgment items offered here are
 * kept for it; past their deadline, or when the lease ends, each goes to you directly from its
 * persisted notice. Without a lease an offer is recorded as `direct` and the caller notifies as it
 * always has, which is what keeps the avatar off by default.
 */
export class AvatarHold implements AvatarHoldPort {
  private readonly listeners = new Set<AvatarHoldListener>()
  private readonly purgeListeners = new Set<AvatarHoldPurgeListener>()
  private readonly now: () => number
  private readonly setTimer: (run: () => void, delayMs: number) => () => void
  private cancelDeadline: (() => void) | null = null
  private cancelLease: (() => void) | null = null
  private cancelRetry: (() => void) | null = null
  private delivering = new Set<string>()
  private disposed = false

  constructor(private readonly deps: AvatarHoldDeps) {
    this.now = deps.now ?? Date.now
    this.setTimer = deps.setTimer ?? defaultSetTimer
  }

  /**
   * Replays what a restart interrupted: held items with no live lease or a passed deadline go to
   * you directly, and items moved to `delivered-direct` without a receipt are notified again.
   */
  start(): void {
    const lease = this.liveLease()
    if (lease === null) {
      this.deps.persistence.saveLease(null)
      this.deliverHeld(this.ownHeld(), 'lease-end')
    } else {
      this.scheduleLease(lease)
      this.deliverHeld(
        this.ownHeld().filter((item) => item.deadlineAt <= this.now()),
        'deadline'
      )
    }
    this.retryUnreceipted()
    this.scheduleDeadline()
  }

  dispose(): void {
    this.disposed = true
    this.cancelDeadline?.()
    this.cancelLease?.()
    this.cancelRetry?.()
    this.listeners.clear()
    this.purgeListeners.clear()
  }

  /**
   * Records a judgment item: `held` with a live lease, otherwise `direct`. `direct` tells the
   * caller to notify as it does today. Kinds outside the judgment set are not recorded, and an
   * item already open under the same `holdKey` keeps its first record.
   */
  offer(input: InboxItemInput): 'held' | 'direct' {
    if (!JUDGMENT_KINDS.has(input.kind)) {
      return 'direct'
    }
    try {
      const existing = this.deps.persistence.findByHoldKey(input.holdKey, OPEN_STATES)
      if (existing !== null) {
        return HELD_STATES.includes(existing.state) ? 'held' : 'direct'
      }
      const holds = !input.informational && input.directNotice !== null && this.liveLease() !== null
      const at = this.now()
      const item = this.deps.persistence.save({
        ...input,
        originalText: input.originalText.slice(0, AVATAR_ORIGINAL_TEXT_MAX),
        id: createTimeOrderedId('itm_', at),
        hostId: this.deps.hostId,
        remoteItemId: null,
        summary: null,
        deadlineAt: at + (input.blocked ? AVATAR_BLOCKED_DEADLINE_MS : AVATAR_DELIVERY_DEADLINE_MS),
        state: holds ? 'held' : 'direct',
        batchId: null,
        settledBy: null,
        createdAt: at,
        updatedAt: at
      })
      this.emit(item)
      if (holds) {
        this.scheduleDeadline()
      }
      return holds ? 'held' : 'direct'
    } catch (error) {
      this.warn('an offered item could not be recorded; it is delivered directly', {
        holdKey: input.holdKey,
        error: String(error)
      })
      return 'direct'
    }
  }

  /** True while an item under `holdKey`, this host's or one mirrored here, is held or batched for the avatar. */
  isHeld(holdKey: string): boolean {
    try {
      return this.heldUnder(holdKey).some(
        (key) => this.deps.persistence.findByHoldKey(key, HELD_STATES) !== null
      )
    } catch {
      return false
    }
  }

  /** An ask a liaison decision or a worker escalation carries is held under that item's key, not its own. */
  private heldUnder(holdKey: string): string[] {
    const parsed = parseHoldKey(holdKey)
    if (parsed?.kind !== 'ask') {
      return [holdKey]
    }
    return [
      holdKey,
      holdKeyOf({ kind: 'workstream-escalation', askId: parsed.askId }),
      ...(this.deps.decisionHoldKeysForAsk?.(parsed.askId) ?? [])
    ]
  }

  /**
   * Releases items by id. This host's items change state here; items mirrored from a paired
   * host are released there by their `remoteItemId`. Each item's state afterwards is returned,
   * null when the item is unknown or its host could not be reached.
   */
  async release(
    itemIds: string[],
    outcome: HoldReleaseOutcome
  ): Promise<{ items: { itemId: string; state: InboxItemState | null }[] }> {
    const states = new Map<string, InboxItemState | null>()
    const remote = new Map<string, InboxItem[]>()
    for (const itemId of itemIds) {
      const item = this.deps.persistence.get(itemId)
      if (item === null) {
        states.set(itemId, null)
      } else if (item.hostId !== this.deps.hostId) {
        remote.set(item.hostId, [...(remote.get(item.hostId) ?? []), item])
      } else {
        states.set(itemId, this.releaseOwn(item, outcome))
      }
    }
    await Promise.all(
      [...remote].map(async ([hostId, items]) => {
        const answered = await this.releaseRemote(hostId, items, outcome)
        for (const item of items) {
          states.set(item.id, answered.get(item.remoteItemId ?? '') ?? null)
        }
      })
    )
    this.scheduleDeadline()
    return { items: itemIds.map((itemId) => ({ itemId, state: states.get(itemId) ?? null })) }
  }

  /**
   * Releases only this host's own items, for `avatarInbox.release` from the avatar host; it never
   * forwards. Unknown ids and mirrored items answer null.
   */
  releaseLocal(
    itemIds: string[],
    outcome: HoldReleaseOutcome
  ): { items: { itemId: string; state: InboxItemState | null }[] } {
    const items = itemIds.map((itemId) => {
      const item = this.deps.persistence.get(itemId)
      return {
        itemId,
        state:
          item === null || item.hostId !== this.deps.hostId ? null : this.releaseOwn(item, outcome)
      }
    })
    this.scheduleDeadline()
    return { items }
  }

  /** Resolves this host's open item under `holdKey`, for a source that knows the key but not the item. */
  resolveHoldKey(holdKey: string): void {
    const item = this.deps.persistence.findByHoldKey(holdKey, OPEN_STATES)
    if (item !== null && item.hostId === this.deps.hostId) {
      this.releaseOwn(item, 'resolved-elsewhere')
      this.scheduleDeadline()
    }
  }

  /** Whether an open item of this host is about this worktree, so the avatar still needs it. */
  holdsWorktree(worktreeId: string): boolean {
    return this.deps.persistence
      .listByState(OPEN_STATES)
      .some(
        (item) =>
          item.hostId === this.deps.hostId &&
          (item.source.worktreeId === worktreeId || item.origin?.worktreeId === worktreeId)
      )
  }

  /** Resolves every open item of this host whose hold key `matches`, for a source that is gone. */
  resolveHoldKeysWhere(matches: (holdKey: string) => boolean): void {
    const items = this.deps.persistence
      .listByState(OPEN_STATES)
      .filter((item) => item.hostId === this.deps.hostId && matches(item.holdKey))
    for (const item of items) {
      this.releaseOwn(item, 'resolved-elsewhere')
    }
    if (items.length > 0) {
      this.scheduleDeadline()
    }
  }

  /** Erases this host's matching open and retained items and their in-process projections. */
  purgeItems(matches: (item: InboxItem) => boolean): void {
    const items = this.items(INBOX_ITEM_STATE_VALUES)
    const ids = new Set(items.filter(matches).map((item) => item.id))
    // Older reopened cards carry only the original inbox id, not its source.
    const matchesOwn = (item: InboxItem): boolean =>
      item.hostId === this.deps.hostId &&
      (matches(item) || (item.source.kind === 'reopened' && ids.has(item.source.id)))
    for (const item of items) {
      if (item.source.kind === 'reopened' && ids.has(item.source.id)) {
        ids.add(item.id)
      }
    }
    if (ids.size > 0) {
      this.deps.persistence.deleteItems([...ids])
      this.scheduleDeadline()
    }
    for (const listener of this.purgeListeners) {
      listener(matchesOwn, ids.size > 0)
    }
  }

  onPurge(listener: AvatarHoldPurgeListener): () => void {
    this.purgeListeners.add(listener)
    return () => this.purgeListeners.delete(listener)
  }

  /**
   * Sets or ends the avatar's lease on this host. A null or already expired lease ends it, and
   * every held item goes to you directly at once.
   */
  setPresence(lease: AvatarPresenceLease | null): void {
    this.cancelLease?.()
    this.cancelLease = null
    if (lease === null || lease.expiresAt <= this.now()) {
      this.endLease()
      return
    }
    this.deps.persistence.saveLease(lease)
    this.scheduleLease(lease)
  }

  /** The live lease, or null once it has expired. */
  liveLease(): AvatarPresenceLease | null {
    const lease = this.deps.persistence.lease()
    return lease !== null && lease.expiresAt > this.now() ? lease : null
  }

  /** How many of this host's items are held for the avatar now. */
  heldCount(): number {
    return this.ownHeld().length
  }

  /** This host's items in `states`, oldest first. */
  items(states: readonly InboxItemState[]): InboxItem[] {
    return this.deps.persistence
      .listByState(states)
      .filter((item) => item.hostId === this.deps.hostId)
  }

  /** Called with each item this host records and each change to one. Returns the unsubscribe. */
  onItem(listener: AvatarHoldListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private releaseOwn(item: InboxItem, outcome: HoldReleaseOutcome): InboxItemState {
    const [changed] = this.deps.persistence.transition(
      [item.id],
      RELEASE_FROM[outcome],
      (current) => ({
        ...current,
        state: RELEASE_TO[outcome]
      })
    )
    if (changed === undefined) {
      return item.state
    }
    this.emit(changed)
    return changed.state
  }

  private async releaseRemote(
    hostId: string,
    items: InboxItem[],
    outcome: HoldReleaseOutcome
  ): Promise<Map<string, InboxItemState | null>> {
    const remoteIds = items.flatMap((item) =>
      item.remoteItemId === null ? [] : [item.remoteItemId]
    )
    if (this.deps.remote === undefined) {
      return new Map()
    }
    try {
      const answered = await this.deps.remote.release(hostId, remoteIds, outcome)
      return new Map(answered.map((entry) => [entry.itemId, entry.state]))
    } catch (error) {
      this.warn('a paired host did not answer a release', { hostId, error: String(error) })
      return new Map()
    }
  }

  private ownHeld(): InboxItem[] {
    return this.items(['held'])
  }

  private endLease(): void {
    this.deps.persistence.saveLease(null)
    this.deliverHeld(this.ownHeld(), 'lease-end')
    this.scheduleDeadline()
  }

  private scheduleLease(lease: AvatarPresenceLease): void {
    this.cancelLease?.()
    this.cancelLease = this.setTimer(
      () => {
        this.cancelLease = null
        if (this.liveLease() === null) {
          this.endLease()
        } else {
          const current = this.deps.persistence.lease()
          if (current !== null) {
            this.scheduleLease(current)
          }
        }
      },
      Math.max(0, lease.expiresAt - this.now())
    )
  }

  private scheduleDeadline(): void {
    this.cancelDeadline?.()
    this.cancelDeadline = null
    if (this.disposed) {
      return
    }
    const soonest = this.ownHeld().reduce<number | null>(
      (min, item) => (min === null || item.deadlineAt < min ? item.deadlineAt : min),
      null
    )
    if (soonest === null) {
      return
    }
    this.cancelDeadline = this.setTimer(
      () => {
        this.cancelDeadline = null
        this.deliverHeld(
          this.ownHeld().filter((item) => item.deadlineAt <= this.now()),
          'deadline'
        )
        this.scheduleDeadline()
      },
      Math.max(0, soonest - this.now())
    )
  }

  notifyPairedNativeFallback(item: InboxItem): void {
    const reason = item.pairedNativeFallback
    const host = parseExecutionHostId(item.hostId)
    const pairingRevision = item.pairedNativeFallbackRevision
    if (
      item.state === 'delivered-direct' &&
      host?.kind === 'runtime' &&
      pairingRevision !== undefined &&
      item.directNotice?.channel === 'native' &&
      (reason === 'deadline' || reason === 'lease-end') &&
      this.deps.pairedEnvironments?.availability({ id: host.environmentId, pairingRevision }) ===
        'available'
    ) {
      void this.notify(item, reason)
    }
  }

  /** Moves held items to `delivered-direct` in one step, so a pass can never take them too, then notifies. */
  private deliverHeld(items: InboxItem[], reason: AvatarDirectDeliveryReason): void {
    if (items.length === 0) {
      return
    }
    const moved = this.deps.persistence.transition(
      items.map((item) => item.id),
      ['held'],
      (current) => ({ ...current, state: 'delivered-direct' })
    )
    for (const item of moved) {
      this.emit(item)
      void this.notify(item, reason)
    }
  }

  private async notify(item: InboxItem, reason: AvatarDirectDeliveryReason): Promise<void> {
    if (this.delivering.has(item.id) || this.deps.hasReceipt(item.id)) {
      return
    }
    this.delivering.add(item.id)
    let delivered = false
    try {
      delivered = await this.deps.deliver(item, reason)
    } catch (error) {
      this.warn('a held item could not be delivered directly', {
        itemId: item.id,
        error: String(error)
      })
    } finally {
      this.delivering.delete(item.id)
    }
    if (!delivered) {
      this.scheduleRetry()
    }
  }

  private retryUnreceipted(): void {
    for (const item of this.deps.persistence.listByState(['delivered-direct'])) {
      if (item.hostId === this.deps.hostId) {
        void this.notify(item, item.deadlineAt <= this.now() ? 'deadline' : 'lease-end')
      } else {
        this.notifyPairedNativeFallback(item)
      }
    }
  }

  private scheduleRetry(): void {
    if (this.cancelRetry !== null || this.disposed) {
      return
    }
    this.cancelRetry = this.setTimer(() => {
      this.cancelRetry = null
      this.retryUnreceipted()
    }, DELIVERY_RETRY_MS)
  }

  private emit(item: InboxItem): void {
    for (const listener of this.listeners) {
      try {
        listener(item)
      } catch (error) {
        this.warn('a hold listener failed', { itemId: item.id, error: String(error) })
      }
    }
  }

  private warn(message: string, fields: Record<string, unknown>): void {
    if (this.deps.warn) {
      this.deps.warn(message, fields)
    } else {
      console.warn(`[avatar] ${message}`, fields)
    }
  }
}

let activeHold: AvatarHold | null = null

/** This host's hold, for offer sites that must not import the runtime. Null until startup builds it. */
export function getAvatarHold(): AvatarHold | null {
  return activeHold
}

export function setAvatarHold(hold: AvatarHold | null): void {
  activeHold = hold
}
