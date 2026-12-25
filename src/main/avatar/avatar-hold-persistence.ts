import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import {
  ownerAnswerOf,
  withoutOwnerAnswer,
  type StoredInboxItem
} from '../../shared/avatar/avatar-owner-answer'
import { inboxItemSchema } from '../../shared/avatar/avatar-schema'
import {
  AVATAR_RESOLVED_ITEM_RETENTION_MS,
  type AvatarDeliveryReceipt,
  type InboxItem,
  type InboxItemState,
  type OwnerAnswerDelivery
} from '../../shared/avatar/avatar-types'
import { writeDurableSecureJsonFile } from '../../shared/secure-file'
import { parseStoredJson } from './avatar-database'
import type { AvatarDeliveryStore } from './avatar-delivery-store'
import type { AvatarHoldPersistence, AvatarPresenceLease } from './avatar-hold'
import type { AvatarInboxStore } from './avatar-inbox-store'

/** Check-before-notify, write-after receipts of every direct or batch delivery. */
export type AvatarDeliveryReceipts = {
  has(itemId: string): boolean
  /** Writes the receipt unless one exists. False when the item was already receipted. */
  record(receipt: Omit<AvatarDeliveryReceipt, 'deliveredAt'>): boolean
}

/**
 * The avatar host's hold over `avatar_inbox_items`, the table its inbox reads. The lease lives in
 * memory, because the avatar runs in this process and a restart ends its presence.
 */
export function createInboxStoreHoldPersistence(inbox: AvatarInboxStore): AvatarHoldPersistence {
  let lease: AvatarPresenceLease | null = null
  return {
    save: (item) => inbox.save(item),
    get: (id) => inbox.get(id),
    findByHoldKey: (holdKey, states) => inbox.findByHoldKey(holdKey, states),
    listByState: (states) => inbox.listByState(states),
    transition: (ids, from, change, ownerAnswer) =>
      inbox.transition(ids, from, change, ownerAnswer),
    ownerAnswer: (id) => inbox.ownerAnswer(id),
    ownerAnswers: () => inbox.ownerAnswers(),
    changeOwnerAnswers: (ids, change) => inbox.changeOwnerAnswers(ids, change),
    deleteItems: (ids) => inbox.deleteItems(ids),
    lease: () => lease,
    saveLease: (next) => {
      lease = next
    }
  }
}

export function createDeliveryStoreReceipts(
  deliveries: AvatarDeliveryStore
): AvatarDeliveryReceipts {
  return {
    has: (itemId) => deliveries.receipt(itemId) !== null,
    record: (receipt) => deliveries.recordReceipt(receipt)
  }
}

const HELD_ITEMS_FILE = join('fork-avatar', 'held-items.json')
const PRUNABLE_STATES: readonly InboxItemState[] = ['resolved', 'settled']

const leaseSchema = z.looseObject({
  avatarHostId: z.string(),
  expiresAt: z.number(),
  holderDeviceId: z.string().optional()
})
const receiptSchema = z.looseObject({
  itemId: z.string(),
  channel: z.string(),
  notificationId: z.string().nullable(),
  deliveredAt: z.number()
})
const heldItemsFileSchema = z.looseObject({
  lease: leaseSchema.nullable().catch(null),
  items: z.array(z.unknown()).catch([]),
  receipts: z.array(receiptSchema).catch([])
})

function receiptChannel(channel: string): AvatarDeliveryReceipt['channel'] {
  return channel === 'native' || channel === 'workstream-decision' || channel === 'batch'
    ? channel
    : 'delivery-service'
}

/**
 * A paired host's hold and receipts in `<profile>/fork-avatar/held-items.json`, written whole and
 * durably on each change so a crash keeps the previous file. The lease persists too, so a host
 * restarted inside the avatar's lease keeps holding. A missing or unreadable file starts empty.
 */
export class AvatarHeldItemsFile implements AvatarHoldPersistence, AvatarDeliveryReceipts {
  private loaded: {
    lease: AvatarPresenceLease | null
    items: Map<string, InboxItem>
    receipts: Map<string, AvatarDeliveryReceipt>
  } | null = null

  constructor(
    private readonly profileDirectory: () => string,
    private readonly now: () => number = Date.now
  ) {}

  save(item: InboxItem): InboxItem {
    const state = this.state()
    const saved = withoutOwnerAnswer(item)
    const ownerAnswer = this.ownerAnswer(item.id)
    state.items.delete(item.id)
    state.items.set(item.id, { ...saved, ...(ownerAnswer ? { ownerAnswer } : {}) })
    this.flush()
    return saved
  }

  get(id: string): InboxItem | null {
    const item = this.state().items.get(id)
    return item === undefined ? null : withoutOwnerAnswer(item)
  }

  findByHoldKey(holdKey: string, states: readonly InboxItemState[]): InboxItem | null {
    const match = [...this.state().items.values()].findLast(
      (item) => item.holdKey === holdKey && states.includes(item.state)
    )
    return match === undefined ? null : withoutOwnerAnswer(match)
  }

  listByState(states: readonly InboxItemState[]): InboxItem[] {
    return [...this.state().items.values()]
      .filter((item) => states.includes(item.state))
      .map(withoutOwnerAnswer)
  }

  ownerAnswer(id: string): OwnerAnswerDelivery | undefined {
    const item = this.state().items.get(id)
    return item === undefined ? undefined : ownerAnswerOf(item)
  }

  ownerAnswers(): { item: InboxItem; ownerAnswer: OwnerAnswerDelivery }[] {
    return [...this.state().items.values()].flatMap((item) => {
      const ownerAnswer = ownerAnswerOf(item)
      return ownerAnswer === undefined ? [] : [{ item: withoutOwnerAnswer(item), ownerAnswer }]
    })
  }

  changeOwnerAnswers(
    ids: readonly string[],
    change: (current: OwnerAnswerDelivery) => OwnerAnswerDelivery
  ): void {
    this.write((items) => {
      let changed = false
      for (const id of ids) {
        const item = items.get(id)
        const current = item === undefined ? undefined : ownerAnswerOf(item)
        if (item !== undefined && current !== undefined) {
          const next: StoredInboxItem = { ...item, ownerAnswer: change(current) }
          items.set(id, next)
          changed = true
        }
      }
      return changed
    })
  }

  transition(
    ids: readonly string[],
    from: readonly InboxItemState[],
    change: (item: InboxItem) => InboxItem,
    ownerAnswer?: OwnerAnswerDelivery
  ): InboxItem[] {
    const changed: InboxItem[] = []
    this.write((items) => {
      for (const id of ids) {
        const current = items.get(id)
        if (current === undefined || !from.includes(current.state)) {
          continue
        }
        const next = { ...change(withoutOwnerAnswer(current)), updatedAt: this.now() }
        const answer = ownerAnswer ?? ownerAnswerOf(current)
        items.set(id, { ...next, ...(answer ? { ownerAnswer: answer } : {}) })
        changed.push(next)
      }
      return changed.length > 0
    })
    return changed
  }

  /** Changes a copy and keeps it only once it is on disk, so a failed write changes nothing. */
  private write(change: (items: Map<string, InboxItem>) => boolean): void {
    const current = this.state()
    const next = { ...current, items: new Map(current.items), receipts: new Map(current.receipts) }
    if (!change(next.items)) {
      return
    }
    this.flush(next)
    this.loaded = next
  }

  deleteItems(ids: readonly string[]): void {
    this.write((items) => {
      let deleted = false
      for (const id of ids) {
        deleted = items.delete(id) || deleted
      }
      return deleted
    })
  }

  lease(): AvatarPresenceLease | null {
    return this.state().lease
  }

  saveLease(lease: AvatarPresenceLease | null): void {
    const state = this.state()
    if (state.lease === null && lease === null) {
      return
    }
    state.lease = lease
    this.flush()
  }

  has(itemId: string): boolean {
    return this.state().receipts.has(itemId)
  }

  record(receipt: Omit<AvatarDeliveryReceipt, 'deliveredAt'>): boolean {
    const state = this.state()
    if (state.receipts.has(receipt.itemId)) {
      return false
    }
    state.receipts.set(receipt.itemId, { ...receipt, deliveredAt: this.now() })
    this.flush()
    return true
  }

  private path(): string {
    return join(this.profileDirectory(), HELD_ITEMS_FILE)
  }

  private state(): NonNullable<AvatarHeldItemsFile['loaded']> {
    if (this.loaded === null) {
      this.loaded = this.read()
    }
    return this.loaded
  }

  private read(): NonNullable<AvatarHeldItemsFile['loaded']> {
    let text: string | null = null
    try {
      text = readFileSync(this.path(), 'utf8')
    } catch {
      text = null
    }
    const parsed = heldItemsFileSchema.safeParse(text === null ? {} : parseStoredJson(text))
    const file = parsed.success ? parsed.data : { lease: null, items: [], receipts: [] }
    const items = new Map<string, InboxItem>()
    for (const raw of file.items) {
      const item = inboxItemSchema.safeParse(raw)
      if (item.success) {
        items.set(item.data.id, item.data)
      }
    }
    const receipts = new Map<string, AvatarDeliveryReceipt>(
      file.receipts.map((receipt) => [
        receipt.itemId,
        { ...receipt, channel: receiptChannel(receipt.channel) }
      ])
    )
    return { lease: file.lease, items, receipts }
  }

  /** Drops resolved and settled items a week old, and receipts whose item is gone, then writes. */
  private flush(state = this.state()): void {
    const cutoff = this.now() - AVATAR_RESOLVED_ITEM_RETENTION_MS
    for (const [id, item] of state.items) {
      if (
        PRUNABLE_STATES.includes(item.state) &&
        item.updatedAt < cutoff &&
        ownerAnswerOf(item)?.state !== 'pending'
      ) {
        state.items.delete(id)
      }
    }
    for (const itemId of state.receipts.keys()) {
      if (!state.items.has(itemId)) {
        state.receipts.delete(itemId)
      }
    }
    const target = this.path()
    mkdirSync(dirname(target), { recursive: true })
    writeDurableSecureJsonFile(target, {
      lease: state.lease,
      items: [...state.items.values()],
      receipts: [...state.receipts.values()]
    })
  }
}
