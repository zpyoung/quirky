import type { InboxItem, InboxItemState } from '../../shared/avatar/avatar-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { AvatarGateError, type AvatarHoldPort } from './avatar-gate-contract'
import { AVATAR_BATCH_ID_PREFIX } from './avatar-inbox'
import { isLocalAvatarHost } from './avatar-rpc-port'
import type { AvatarStores } from './avatar-stores'
import { isAvatarFollowUpReport } from './avatar-follow-up-report'

/** One notification per batch; the phone and an in-process banner replace by this id. */
export function avatarBatchNotificationId(batchId: string): string {
  return `avatar:batch:${batchId}`
}

export type AvatarBatchNotice = { notificationId: string; count: number; summary: string | null }

export type AvatarPassDeps = {
  stores: Pick<AvatarStores, 'database' | 'inbox' | 'deliveries' | 'log'>
  hold: AvatarHoldPort
  /** Shows "N need you". False when nothing could show it yet, so the batch stays `sending`. */
  notify(notice: AvatarBatchNotice): Promise<boolean>
  dismiss(notificationId: string): void
  now?: () => number
  warn?: (message: string, fields: Record<string, unknown>) => void
}

const OPEN_STATES: readonly InboxItemState[] = ['direct', 'held', 'batched', 'delivered-direct']

/** The summary `pass` stamped on every item of a batch; null when the items don't share one. */
function batchSummary(items: readonly (InboxItem | null)[]): string | null {
  const summaries = new Set(items.map((item) => item?.summary ?? null))
  const [only] = summaries
  return summaries.size === 1 ? (only ?? null) : null
}

/**
 * The avatar's `avatar_pass`: puts held items in a batch and tells you once. Delivery is
 * at-least-once with one stable notification id per batch, and an item already notified by any
 * other path is never notified again.
 */
export class AvatarPass {
  private readonly dismissed = new Set<string>()
  private sending: Promise<void> = Promise.resolve()

  constructor(private readonly deps: AvatarPassDeps) {}

  /**
   * Batches the named items that are still held, in one transaction, so a deadline can never
   * deliver one of them too. Refused when none of them is held; avatar reports are never passed.
   */
  async pass(args: { itemIds: string[]; summary?: string }): Promise<{ batchId: string }> {
    const { stores } = this.deps
    const batchId = createTimeOrderedId(AVATAR_BATCH_ID_PREFIX, this.now())
    const batched = stores.database.write(() => {
      const itemIds = args.itemIds.filter((id) => {
        const item = stores.inbox.get(id)
        return item !== null && !isAvatarFollowUpReport(item)
      })
      const moved = stores.inbox.transition(itemIds, ['held'], (item) => ({
        ...item,
        state: 'batched',
        batchId,
        summary: args.summary ?? item.summary
      }))
      if (moved.length > 0) {
        stores.deliveries.insertSendingBatch(
          batchId,
          moved.map((item) => item.id)
        )
      }
      return moved
    })
    if (batched.length === 0) {
      throw new AvatarGateError(
        'avatar_verb_refused',
        'None of those items is still held for the user. Read agent reports as updates, without asking for acknowledgment.',
        { itemIds: args.itemIds }
      )
    }
    stores.log.append({
      kind: 'passed',
      target: null,
      body: {
        batchId,
        itemIds: batched.map((item) => item.id),
        ...(args.summary === undefined ? {} : { summary: args.summary })
      }
    })
    await this.serialized(() => this.send(batchId, args.summary ?? null))
    return { batchId }
  }

  /**
   * After a restart: every batch still `sending` asks its remote hosts again, then notifies under
   * the same id with the summary its items carry.
   */
  resumeSending(): Promise<void> {
    const { stores } = this.deps
    return this.serialized(async () => {
      for (const batch of stores.deliveries.listSendingBatches()) {
        const items = batch.itemIds.map((id) => stores.inbox.get(id))
        await this.send(batch.batchId, batchSummary(items))
      }
    })
  }

  /** Dismisses each sent batch's notification once every item in it has resolved. */
  dismissResolved(): void {
    const { stores } = this.deps
    for (const batch of stores.deliveries.listSentBatches()) {
      if (this.dismissed.has(batch.batchId)) {
        continue
      }
      const open = batch.itemIds.some((id) => {
        const state = stores.inbox.get(id)?.state
        return state !== undefined && OPEN_STATES.includes(state)
      })
      if (!open) {
        this.dismissed.add(batch.batchId)
        this.deps.dismiss(avatarBatchNotificationId(batch.batchId))
      }
    }
  }

  private serialized(task: () => Promise<void>): Promise<void> {
    const run = this.sending.then(task, task)
    this.sending = run.catch(() => undefined)
    return run
  }

  private async send(batchId: string, summary: string | null): Promise<void> {
    const { stores } = this.deps
    const batch = stores.deliveries.getBatch(batchId)
    if (batch === null || batch.state !== 'sending') {
      return
    }
    const items = batch.itemIds
      .map((id) => stores.inbox.get(id))
      .filter((item): item is InboxItem => item?.state === 'batched' && item.batchId === batchId)
    const kept = await this.confirmRemote(items)
    stores.deliveries.setBatchItems(
      batchId,
      kept.map((item) => item.id)
    )
    const notificationId = avatarBatchNotificationId(batchId)
    const unreceipted = kept.filter((item) => stores.deliveries.receipt(item.id) === null)
    if (unreceipted.length > 0) {
      let shown = false
      try {
        shown = await this.deps.notify({ notificationId, count: unreceipted.length, summary })
      } catch (error) {
        this.warn('a batch notification failed', { batchId, error: String(error) })
      }
      if (!shown) {
        return
      }
    }
    stores.database.write(() => {
      stores.deliveries.markBatchSent(batchId)
      for (const item of unreceipted) {
        stores.deliveries.recordReceipt({ itemId: item.id, channel: 'batch', notificationId })
      }
    })
    const local = kept.filter((item) => isLocalAvatarHost(item.hostId)).map((item) => item.id)
    if (local.length > 0) {
      await this.deps.hold.release(local, 'delivered')
    }
  }

  /**
   * Asks each remote host to stop its deadline for the batch's items. An item the host already
   * delivered directly, or that resolved there, leaves the batch; so does every item of a host
   * that can't be reached, which its own deadline still protects.
   */
  private async confirmRemote(items: InboxItem[]): Promise<InboxItem[]> {
    const remote = items.filter((item) => !isLocalAvatarHost(item.hostId))
    if (remote.length === 0) {
      return items
    }
    let answered: Map<string, InboxItemState | null>
    try {
      const { items: states } = await this.deps.hold.release(
        remote.map((item) => item.id),
        'delivered'
      )
      answered = new Map(states.map((entry) => [entry.itemId, entry.state]))
    } catch (error) {
      this.warn('remote hosts could not confirm a batch', { error: String(error) })
      answered = new Map()
    }
    const dropped = new Set<string>()
    for (const item of remote) {
      const state = answered.get(item.id) ?? null
      if (state === 'batched') {
        continue
      }
      dropped.add(item.id)
      const next: InboxItemState =
        state === 'delivered-direct' || state === 'resolved' || state === 'settled' ? state : 'held'
      this.deps.stores.inbox.transition([item.id], ['batched'], (current) => ({
        ...current,
        state: next,
        batchId: null
      }))
    }
    return items.filter((item) => !dropped.has(item.id))
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private warn(message: string, fields: Record<string, unknown>): void {
    if (this.deps.warn) {
      this.deps.warn(message, fields)
    } else {
      console.warn(`[avatar] ${message}`, fields)
    }
  }
}
