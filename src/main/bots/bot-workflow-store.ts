import { z } from 'zod'
import { botItemSchema } from '../../shared/bots/bot-schema'
import { BOT_OPEN_ITEM_STATUSES, type BotItem } from '../../shared/bots/bot-types'
import { botHandoffLineage, type BotHandoffLineage } from '../../shared/bots/bot-handoff'
import type { BotDatabase } from './bot-database'
import { parseJson } from './bot-side-store'
import type { BotStore } from './bot-store'

const delivery = z.discriminatedUnion('state', [
  z.strictObject({ state: z.enum(['pending', 'queued']), sessionId: z.null(), chatId: z.null() }),
  z.strictObject({
    state: z.enum(['sending', 'delivered']),
    sessionId: z.string().min(1),
    chatId: z.string().min(1)
  })
])
export type BotItemDelivery = z.infer<typeof delivery>
const handoff = z.strictObject({
  stepKey: z.string().min(1),
  attempt: z.number().int().positive(),
  lineage: z.preprocess(parseJson, botHandoffLineage),
  text: z.string().min(1),
  delivery
})
export type BotWorkflowItemInfo = z.infer<typeof handoff>
const storedItem = z.object({
  id: z.string(),
  bot_id: z.string(),
  number: z.number(),
  status: z.string(),
  item_json: z.preprocess(parseJson, botItemSchema)
})

/**
 * The items a workflow step hands to a bot. The step key lives in a column with a unique index
 * over open items, so the same step cannot open two items however the calls interleave.
 */
export class BotWorkflowStore {
  constructor(
    private readonly database: BotDatabase,
    private readonly items: Pick<BotStore, 'openItem'>
  ) {}

  /** Opens the item for a step key, or returns the open one an earlier call made. */
  open(input: {
    botId: string
    title: string
    text: string
    externalKey: string
    attempt: number
    lineage: BotHandoffLineage
  }): { item: BotItem; created: boolean } {
    const lineage = botHandoffLineage.parse(input.lineage)
    return this.database.write((db) => {
      const open = this.findByExternalKey(input.externalKey).find((item) =>
        BOT_OPEN_ITEM_STATUSES.includes(item.status)
      )
      if (open) {
        if (!this.info(open.id)) {
          throw new Error('Cannot verify prior bot delivery.')
        }
        db.prepare(
          'UPDATE bot_items SET workflow_attempt = MAX(COALESCE(workflow_attempt, 0), ?) WHERE id = ?'
        ).run(input.attempt, open.id)
        return { item: open, created: false }
      }
      const item = this.items.openItem({
        botId: input.botId,
        title: input.title,
        askedBy: 'avatar',
        asker: 'Workflow',
        status: 'working',
        chatId: null
      })
      db.prepare(
        `UPDATE bot_items SET external_key = ?, workflow_attempt = ?, workflow_lineage_json = ?,
           workflow_text = ?, delivery_state = 'pending' WHERE id = ?`
      ).run(input.externalKey, input.attempt, JSON.stringify(lineage), input.text, item.id)
      return { item, created: true }
    })
  }

  /** Every item carrying the step key, highest attempt first. */
  findByExternalKey(externalKey: string): BotItem[] {
    // Skipping an unreadable item would make a completed attempt look unclaimed.
    return this.database
      .connection()
      .prepare(
        `SELECT id, bot_id, number, status, item_json FROM bot_items WHERE external_key = ?
        ORDER BY workflow_attempt DESC, number DESC`
      )
      .all(externalKey)
      .map((row) => {
        const parsed = storedItem.safeParse(row)
        if (parsed.success) {
          const { id, bot_id, number, status, item_json: item } = parsed.data
          if (
            item.id === id &&
            item.botId === bot_id &&
            item.number === number &&
            item.status === status
          ) {
            return item
          }
        }
        throw new Error('Cannot verify prior bot delivery.')
      })
  }

  info(itemId: string): BotWorkflowItemInfo | null {
    const row = this.database
      .connection()
      .prepare(
        `SELECT external_key, workflow_attempt, workflow_lineage_json, workflow_text,
           delivery_state, delivery_session_id, delivery_chat_id FROM bot_items WHERE id = ?`
      )
      .get(itemId)
    if (!row) {
      return null
    }
    const result = handoff.safeParse({
      stepKey: Reflect.get(row, 'external_key'),
      attempt: Reflect.get(row, 'workflow_attempt'),
      lineage: Reflect.get(row, 'workflow_lineage_json'),
      text: Reflect.get(row, 'workflow_text'),
      delivery: {
        state: Reflect.get(row, 'delivery_state'),
        sessionId: Reflect.get(row, 'delivery_session_id'),
        chatId: Reflect.get(row, 'delivery_chat_id')
      }
    })
    return result.success ? result.data : null
  }

  setDelivery(itemId: string, delivery: BotItemDelivery): void {
    this.database.write((db) =>
      db
        .prepare(
          `UPDATE bot_items SET delivery_state = ?, delivery_session_id = ?, delivery_chat_id = ?
           WHERE id = ?`
        )
        .run(delivery.state, delivery.sessionId, delivery.chatId, itemId)
    )
  }

  /** Runs `work` in the bots database transaction, so a queue push and a delivery state change commit together. */
  atomically<T>(work: () => T): T {
    return this.database.write(() => work())
  }
}
