import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotDefinition, BotItem } from '../../shared/bots/bot-types'
import type Database from '../sqlite/sync-database'
import { BOT_DATABASE_SCHEMA_VERSION, BotDatabase } from './bot-database'
import {
  historicalBotDatabase,
  PREVIEW_V8,
  PREVIEW_V9,
  RELEASED_V8
} from './bot-database-history.test-fixture'
import { BotDeliveryStore } from './bot-delivery-store'
import { BotStore } from './bot-store'

const bot: BotDefinition = {
  id: 'bot-scout',
  name: 'Scout',
  instructions: 'Triage what you are handed.',
  channels: ['home'],
  schedule: null,
  template: null,
  model: null,
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null
}
const lineage = { runId: 'wfr_1', stepId: 'hand', depth: 1 }

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-bot-upgrade-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** An item exactly as the bots store writes it, to seed a file of an earlier schema. */
function storedItem(): { item: BotItem; row: Database.BindValue[] } {
  const scratch = new BotDatabase(':memory:')
  const store = new BotStore(scratch)
  store.saveBot(bot)
  const item = store.openItem({
    botId: bot.id,
    title: 'QRK-1 Flaky login',
    askedBy: 'avatar',
    asker: 'Workflow',
    status: 'working',
    chatId: null
  })
  const stored = Object(
    scratch
      .connection()
      .prepare('SELECT id, bot_id, number, status, updated_ms, item_json FROM bot_items')
      .get()
  )
  const row = ['id', 'bot_id', 'number', 'status', 'updated_ms', 'item_json'].map((name) =>
    Reflect.get(stored, name)
  )
  scratch.close()
  return { item, row }
}

function seedItem(db: Database.Database, row: Database.BindValue[]): void {
  db.prepare(
    `INSERT INTO bot_items (id, bot_id, number, status, updated_ms, item_json)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(...row)
  db.prepare('INSERT INTO bots (id, bot_json, deleted_ms, updated_ms) VALUES (?, ?, NULL, 1)').run(
    bot.id,
    JSON.stringify(bot)
  )
}

function seedDelivery(db: Database.Database): void {
  db.prepare(
    `INSERT INTO bot_deliveries (id, bot_id, occurrence_key, source, lane, trigger_json, state,
       available_ms, submission_id, created_ms, updated_ms)
     VALUES ('bdel_kept', ?, 'wait:w1', 'wait', 'home', ?, 'ready', 1, 'bdlv_kept', 1, 1)`
  ).run(
    bot.id,
    JSON.stringify({ botId: bot.id, kind: 'timer', askedBy: 'timer', title: 'Check', text: 'kept' })
  )
}

function open(directory: string): { database: BotDatabase; store: BotStore } {
  const database = new BotDatabase(directory)
  return { database, store: new BotStore(database) }
}

function tableNames(database: BotDatabase): string[] {
  return database
    .connection()
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => String(Reflect.get(Object(row), 'name')))
}

describe('upgrading bots.db to the integrated schema', () => {
  it('keeps a released schema 8 file’s workflow items and moves its queue to deliveries', () => {
    const { item, row } = storedItem()
    historicalBotDatabase(root, RELEASED_V8, 8, (db) => {
      seedItem(db, row)
      db.prepare(
        `UPDATE bot_items SET external_key = 'wfr_1/hand', workflow_attempt = 2,
           workflow_lineage_json = ?, workflow_text = 'Look into it.', delivery_state = 'queued'
         WHERE id = ?`
      ).run(JSON.stringify(lineage), item.id)
      db.prepare('INSERT INTO bot_settings (key, value_json) VALUES (?, ?)').run(
        `queue:${bot.id}`,
        JSON.stringify([
          {
            botId: bot.id,
            kind: 'avatar',
            askedBy: 'avatar',
            title: item.title,
            itemId: item.id,
            workflow: true,
            text: 'Look into it.'
          }
        ])
      )
    })

    for (let pass = 0; pass < 2; pass += 1) {
      const { database, store } = open(root)
      expect(database.connection().pragma('user_version', { simple: true })).toBe(
        BOT_DATABASE_SCHEMA_VERSION
      )
      expect(store.getItem(item.id)?.title).toBe(item.title)
      expect(store.workflow.findByExternalKey('wfr_1/hand').map(({ id }) => id)).toEqual([item.id])
      expect(store.workflow.info(item.id)).toEqual({
        stepKey: 'wfr_1/hand',
        attempt: 2,
        lineage,
        text: 'Look into it.',
        delivery: { state: 'queued', sessionId: null, chatId: null }
      })
      const waiting = new BotDeliveryStore(database).list(bot.id, ['ready'])
      expect(waiting.map(({ trigger }) => trigger)).toEqual([
        expect.objectContaining({ itemId: item.id, workflow: true })
      ])
      expect(store.listSettings('queue:')).toEqual([])
      expect(tableNames(database)).toContain('bot_assignments')
      database.close()
    }
  })

  it('adds the workflow columns to a preview schema 8 file and keeps its deliveries', () => {
    const { item, row } = storedItem()
    historicalBotDatabase(root, PREVIEW_V8, 8, (db) => {
      seedItem(db, row)
      seedDelivery(db)
    })

    for (let pass = 0; pass < 2; pass += 1) {
      const { database, store } = open(root)
      expect(database.connection().pragma('user_version', { simple: true })).toBe(
        BOT_DATABASE_SCHEMA_VERSION
      )
      expect(new BotDeliveryStore(database).get('bdel_kept')?.trigger?.text).toBe('kept')
      expect(store.getItem(item.id)?.title).toBe(item.title)
      expect(tableNames(database)).toContain('bot_assignments')
      if (pass === 0) {
        const opened = store.workflow.open({
          botId: bot.id,
          title: 'QRK-2',
          text: 'Next step.',
          externalKey: 'wfr_2/hand',
          attempt: 1,
          lineage
        })
        expect(store.workflow.info(opened.item.id)?.delivery.state).toBe('pending')
      } else {
        expect(store.workflow.findByExternalKey('wfr_2/hand')).toHaveLength(1)
      }
      database.close()
    }
  })

  it('adds the workflow columns to a preview schema 9 file and keeps its assignments', () => {
    const { item, row } = storedItem()
    historicalBotDatabase(root, PREVIEW_V9, 9, (db) => {
      seedItem(db, row)
      seedDelivery(db)
      db.prepare(
        `INSERT INTO bot_assignments (id, bot_id, item_id, parent_id, root_id, depth, state,
           input_hash, assignment_json, created_ms, updated_ms)
         VALUES ('asg_kept', ?, ?, NULL, 'asg_kept', 0, 'open', 'hash', '{}', 1, 1)`
      ).run(bot.id, item.id)
    })

    const { database, store } = open(root)
    expect(database.connection().pragma('user_version', { simple: true })).toBe(
      BOT_DATABASE_SCHEMA_VERSION
    )
    expect(database.connection().prepare('SELECT id, item_id FROM bot_assignments').all()).toEqual([
      { id: 'asg_kept', item_id: item.id }
    ])
    expect(new BotDeliveryStore(database).get('bdel_kept')?.trigger?.text).toBe('kept')
    expect(store.workflow.info(item.id)).toBeNull()
    database.close()
  })
})
