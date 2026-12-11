import { z } from 'zod'
import { avatarBatchRecordSchema } from '../../shared/avatar/avatar-schema'
import {
  AVATAR_RESOLVED_ITEM_RETENTION_MS,
  type AvatarBatchRecord,
  type AvatarDeliveryReceipt
} from '../../shared/avatar/avatar-types'
import { parseStoredJson, type AvatarDatabase } from './avatar-database'

function toBatch(row: Record<string, unknown> | undefined): AvatarBatchRecord | null {
  if (row === undefined || typeof row.item_ids_json !== 'string') {
    return null
  }
  const parsed = avatarBatchRecordSchema.safeParse({
    batchId: row.batch_id,
    state: row.state,
    itemIds: parseStoredJson(row.item_ids_json),
    createdAt: row.created_ms,
    sentAt: row.sent_ms
  })
  return parsed.success ? parsed.data : null
}

const receiptRowSchema = z.object({
  item_id: z.string(),
  channel: z.string(),
  notification_id: z.string().nullable(),
  delivered_ms: z.number()
})

/**
 * Batches the avatar passed to you, and one delivery receipt per item. Every path that notifies
 * you about an item checks the receipt first, so an item is never notified twice.
 */
export class AvatarDeliveryStore {
  constructor(
    private readonly database: AvatarDatabase,
    private readonly now: () => number = Date.now
  ) {}

  insertSendingBatch(batchId: string, itemIds: readonly string[]): AvatarBatchRecord {
    const batch: AvatarBatchRecord = {
      batchId,
      state: 'sending',
      itemIds: [...itemIds],
      createdAt: this.now(),
      sentAt: null
    }
    this.database.write((db) =>
      db
        .prepare(
          "INSERT INTO avatar_batches (batch_id, state, item_ids_json, created_ms, sent_ms) VALUES (?, 'sending', ?, ?, NULL)"
        )
        .run(batch.batchId, JSON.stringify(batch.itemIds), batch.createdAt)
    )
    return batch
  }

  getBatch(batchId: string): AvatarBatchRecord | null {
    return toBatch(
      this.database
        .connection()
        .prepare('SELECT * FROM avatar_batches WHERE batch_id = ?')
        .get(batchId)
    )
  }

  /** Batches whose notification may not have gone out yet; re-dispatched on restart with the same id. */
  listSendingBatches(): AvatarBatchRecord[] {
    return this.database
      .connection()
      .prepare("SELECT * FROM avatar_batches WHERE state = 'sending' ORDER BY created_ms")
      .all()
      .map(toBatch)
      .filter((batch): batch is AvatarBatchRecord => batch !== null)
  }

  /** Sent batches with an alert still to dismiss, oldest first. */
  listUndismissedSentBatches(): AvatarBatchRecord[] {
    return this.database
      .connection()
      .prepare(
        "SELECT * FROM avatar_batches WHERE state = 'sent' AND dismissal_confirmed_ms IS NULL AND created_ms >= ? ORDER BY created_ms"
      )
      .all(this.now() - AVATAR_RESOLVED_ITEM_RETENTION_MS)
      .map(toBatch)
      .filter((batch): batch is AvatarBatchRecord => batch !== null)
  }

  /** Narrows a sending batch to the items still in it, e.g. after a remote host delivered some directly. */
  setBatchItems(batchId: string, itemIds: readonly string[]): void {
    this.database.write((db) =>
      db
        .prepare(
          "UPDATE avatar_batches SET item_ids_json = ? WHERE batch_id = ? AND state = 'sending'"
        )
        .run(JSON.stringify(itemIds), batchId)
    )
  }

  markBatchSent(batchId: string): void {
    this.database.write((db) =>
      db
        .prepare("UPDATE avatar_batches SET state = 'sent', sent_ms = ? WHERE batch_id = ?")
        .run(this.now(), batchId)
    )
  }

  confirmBatchDismissal(batchId: string): void {
    this.database.write((db) =>
      db
        .prepare(
          "UPDATE avatar_batches SET dismissal_confirmed_ms = ? WHERE batch_id = ? AND state = 'sent' AND dismissal_confirmed_ms IS NULL"
        )
        .run(this.now(), batchId)
    )
  }

  receipt(itemId: string): AvatarDeliveryReceipt | null {
    const row = receiptRowSchema.safeParse(
      this.database
        .connection()
        .prepare('SELECT * FROM avatar_deliveries WHERE item_id = ?')
        .get(itemId)
    )
    if (!row.success) {
      return null
    }
    const channel = row.data.channel
    return {
      itemId: row.data.item_id,
      channel:
        channel === 'native' || channel === 'workstream-decision' || channel === 'batch'
          ? channel
          : 'delivery-service',
      notificationId: row.data.notification_id,
      deliveredAt: row.data.delivered_ms
    }
  }

  /** Writes the item's receipt unless one exists. Returns false when the item was already delivered. */
  recordReceipt(receipt: Omit<AvatarDeliveryReceipt, 'deliveredAt'>): boolean {
    return this.database.write(
      (db) =>
        Number(
          db
            .prepare(
              'INSERT INTO avatar_deliveries (item_id, channel, notification_id, delivered_ms) VALUES (?, ?, ?, ?) ON CONFLICT(item_id) DO NOTHING'
            )
            .run(receipt.itemId, receipt.channel, receipt.notificationId, this.now()).changes
        ) > 0
    )
  }

  /**
   * Drops sent batches older than 7 days, and receipts whose item no longer exists; a receipt
   * outlives nothing it guards. Returns how many rows were dropped.
   */
  prune(): number {
    const cutoff = this.now() - AVATAR_RESOLVED_ITEM_RETENTION_MS
    return this.database.write((db) => {
      const batches = db
        .prepare("DELETE FROM avatar_batches WHERE state = 'sent' AND created_ms < ?")
        .run(cutoff).changes
      const receipts = db
        .prepare(
          'DELETE FROM avatar_deliveries WHERE item_id NOT IN (SELECT id FROM avatar_inbox_items)'
        )
        .run().changes
      return Number(batches) + Number(receipts)
    })
  }
}
