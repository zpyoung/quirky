import { botItemSchema } from '../../shared/bots/bot-schema'
import { BOT_OPEN_ITEM_STATUSES, type BotItem } from '../../shared/bots/bot-types'
import type { WorkflowLineage } from '../../shared/issues/workflows/workflow-run-types'
import type { BotDatabase } from './bot-database'
import { parseJson, rowsOf } from './bot-side-store'
import type { BotStore } from './bot-store'

export type BotItemDelivery = {
  state: 'pending' | 'queued' | 'sending' | 'delivered'
  /** Minted before the launch and stored with `sending`. */
  sessionId: string | null
  chatId: string | null
}

/** What an item that a workflow handed over remembers about the step. */
export type BotWorkflowItemInfo = {
  stepKey: string
  attempt: number
  lineage: WorkflowLineage
  /** The work the bot is asked to do; kept so a delivery cut short can be sent again. */
  text: string
  delivery: BotItemDelivery
}

const DELIVERY_STATES: readonly BotItemDelivery['state'][] = [
  'pending',
  'queued',
  'sending',
  'delivered'
]

function textOf(row: object, name: string): string | null {
  const value = Reflect.get(row, name)
  return typeof value === 'string' ? value : null
}

function lineageOf(text: string | null): WorkflowLineage | null {
  const parsed = parseJson(text)
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const runId = Reflect.get(parsed, 'runId')
  const stepId = Reflect.get(parsed, 'stepId')
  const depth = Reflect.get(parsed, 'depth')
  return typeof runId === 'string' && typeof stepId === 'string' && typeof depth === 'number'
    ? { runId, stepId, depth }
    : null
}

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
    lineage: WorkflowLineage
  }): { item: BotItem; created: boolean } {
    return this.database.write((db) => {
      const open = this.findByExternalKey(input.externalKey).find((item) =>
        BOT_OPEN_ITEM_STATUSES.includes(item.status)
      )
      if (open) {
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
      ).run(input.externalKey, input.attempt, JSON.stringify(input.lineage), input.text, item.id)
      return { item, created: true }
    })
  }

  /** Every item carrying the step key, highest attempt first. */
  findByExternalKey(externalKey: string): BotItem[] {
    return rowsOf(
      botItemSchema,
      this.database
        .connection()
        .prepare(
          `SELECT item_json FROM bot_items WHERE external_key = ?
           ORDER BY COALESCE(workflow_attempt, 0) DESC, number DESC`
        )
        .all(externalKey),
      'item_json'
    )
  }

  info(itemId: string): BotWorkflowItemInfo | null {
    const row = this.database
      .connection()
      .prepare(
        `SELECT external_key, workflow_attempt, workflow_lineage_json, workflow_text,
           delivery_state, delivery_session_id, delivery_chat_id FROM bot_items WHERE id = ?`
      )
      .get(itemId)
    const stepKey = row ? textOf(row, 'external_key') : null
    const lineage = row ? lineageOf(textOf(row, 'workflow_lineage_json')) : null
    if (!row || stepKey === null || lineage === null) {
      return null
    }
    const state = DELIVERY_STATES.find((candidate) => candidate === textOf(row, 'delivery_state'))
    const attempt = Reflect.get(row, 'workflow_attempt')
    return {
      stepKey,
      attempt: typeof attempt === 'number' ? attempt : 1,
      lineage,
      text: textOf(row, 'workflow_text') ?? '',
      delivery: {
        state: state ?? 'pending',
        sessionId: textOf(row, 'delivery_session_id'),
        chatId: textOf(row, 'delivery_chat_id')
      }
    }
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
