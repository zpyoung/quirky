import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BOT_DATABASE_SCHEMA_VERSION, BOTS_DIRECTORY, BotDatabase } from './bot-database'
import { BotDeliveryStore } from './bot-delivery-store'
import { BotStore } from './bot-store'

const trigger = (text: string, patch: Record<string, unknown> = {}) => ({
  botId: 'bot-a',
  kind: 'timer',
  askedBy: 'timer',
  title: 'Check',
  text,
  ...patch
})

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-bot-deliveries-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** A bots.db as the previous build left it: schema 7 with legacy queue arrays in settings. */
function legacyDatabase(directory: string): void {
  const database = new BotDatabase(directory)
  const db = database.connection()
  db.exec(
    `DROP INDEX bot_deliveries_lane; DROP INDEX bot_deliveries_due; DROP TABLE bot_deliveries;
     DROP TABLE bot_assignment_wakes; DROP TABLE bot_assignment_workers;
     DROP TABLE bot_assignment_evidence; DROP TABLE bot_assignment_results;
     DROP TABLE bot_assignments;`
  )
  const set = db.prepare('INSERT INTO bot_settings (key, value_json) VALUES (?, ?)')
  set.run(
    'queue:bot-a',
    JSON.stringify([
      trigger('first', { chatId: 'chat-1' }),
      trigger('second', { chatId: 'chat-1' }),
      trigger('second', { chatId: 'chat-1' }),
      'not a trigger',
      { botId: 'bot-b', kind: 'timer', title: 'x', text: 'wrong bot', askedBy: 'timer' },
      trigger('home', { kind: 'home', askedBy: 'owner' })
    ])
  )
  set.run('queue:bot-b', '{"not":"an array"}')
  set.run('pause-all', 'false')
  db.pragma('user_version = 7')
  database.close()
}

function summary(database: BotDatabase) {
  return database
    .connection()
    .prepare(
      `SELECT bot_id AS bot, state, lane, error_code AS reason FROM bot_deliveries ORDER BY seq`
    )
    .all()
}

describe('the delivery migration', () => {
  it('moves each legacy queue entry to one ordered row once, quarantining malformed ones', async () => {
    const directory = join(root, 'profile')
    await mkdir(directory)
    legacyDatabase(directory)
    const rehearsal = join(root, 'rehearsal')
    await mkdir(join(rehearsal, BOTS_DIRECTORY), { recursive: true })
    await copyFile(
      join(directory, BOTS_DIRECTORY, 'bots.db'),
      join(rehearsal, BOTS_DIRECTORY, 'bots.db')
    )

    const expected = [
      { bot: 'bot-a', state: 'ready', lane: 'chat:chat-1', reason: null },
      { bot: 'bot-a', state: 'ready', lane: 'chat:chat-1', reason: null },
      { bot: 'bot-a', state: 'ready', lane: 'chat:chat-1', reason: null },
      { bot: 'bot-a', state: 'dead', lane: 'solo:legacy:3', reason: 'malformed' },
      { bot: 'bot-a', state: 'dead', lane: 'solo:legacy:4', reason: 'malformed' },
      { bot: 'bot-a', state: 'ready', lane: 'home', reason: null },
      { bot: 'bot-b', state: 'dead', lane: 'solo:legacy:malformed', reason: 'malformed' }
    ]
    for (const path of [rehearsal, directory]) {
      const first = new BotDatabase(path)
      expect(first.connection().pragma('user_version', { simple: true })).toBe(
        BOT_DATABASE_SCHEMA_VERSION
      )
      expect(summary(first)).toEqual(expected)
      const store = new BotStore(first)
      expect(store.listSettings('queue:')).toEqual([])
      expect(store.getSetting('pause-all')).toBe(false)
      const deliveries = new BotDeliveryStore(first)
      expect(deliveries.list('bot-a', ['ready']).map(({ trigger: t }) => t?.text)).toEqual([
        'home',
        'second',
        'second',
        'first'
      ])
      // only the head of a chat may go, so the copies keep their order
      expect(deliveries.nextReady('bot-a', Date.now())?.trigger?.text).toBe('first')
      first.close()
      const second = new BotDatabase(path)
      expect(summary(second)).toEqual(expected)
      second.close()
    }
  })

  it('refuses writes from a build that predates the delivery schema', async () => {
    const directory = join(root, 'newer')
    await mkdir(directory)
    const current = new BotDatabase(directory)
    current.connection().pragma(`user_version = ${BOT_DATABASE_SCHEMA_VERSION + 1}`)
    current.close()
    const older = new BotDatabase(directory)
    expect(() => older.write(() => undefined)).toThrow('read-only')
    older.close()
  })
})

describe('delivery rows', () => {
  it('takes an occurrence in only with its source, and only once', () => {
    const database = new BotDatabase(':memory:')
    const deliveries = new BotDeliveryStore(database)
    const store = new BotStore(database)
    const input = {
      botId: 'bot-a',
      occurrenceKey: 'wait:w1',
      source: 'wait',
      trigger: { botId: 'bot-a', kind: 'timer', askedBy: 'timer', title: 'Check', text: 'Wake' }
    } as const
    expect(deliveries.intake(input, () => false)).toBe('stale')
    expect(deliveries.list('bot-a')).toEqual([])
    expect(() =>
      deliveries.intake(input, () => {
        store.setSetting('schedule-cursor', 1)
        throw new Error('the source write failed')
      })
    ).toThrow('the source write failed')
    expect(deliveries.list('bot-a')).toEqual([])
    expect(store.getSetting('schedule-cursor')).toBeUndefined()
    expect(deliveries.intake(input, () => true)).toBe('admitted')
    expect(deliveries.intake(input, () => true)).toBe('duplicate')
    expect(
      deliveries.intake({ ...input, trigger: { ...input.trigger, text: 'Something else' } })
    ).toBe('conflict')
    expect(deliveries.list('bot-a')).toHaveLength(1)
    database.close()
  })

  it('finds replayed work for a bot that can’t run already waiting', () => {
    const database = new BotDatabase(':memory:')
    const deliveries = new BotDeliveryStore(database)
    const trigger = {
      botId: 'bot-a',
      kind: 'pull-request',
      askedBy: 'pull-request',
      title: 'PR #7',
      text: 'Checks failed at abc123'
    } as const
    const deferred = (key: string) =>
      deliveries.intake({ botId: 'bot-a', occurrenceKey: key, source: 'deferred', trigger })
    expect(deferred('deferred:1')).toBe('admitted')
    expect(deferred('deferred:2')).toBe('duplicate')
    expect(deliveries.list('bot-a')).toHaveLength(1)
    database.close()
  })

  it('lets only one claimer win and keeps a stale attempt from settling a newer one', () => {
    const database = new BotDatabase(':memory:')
    const deliveries = new BotDeliveryStore(database)
    deliveries.intake({
      botId: 'bot-a',
      occurrenceKey: 'wait:w1',
      source: 'wait',
      trigger: { botId: 'bot-a', kind: 'timer', askedBy: 'timer', title: 'Check', text: 'Wake' }
    })
    const [row] = deliveries.list('bot-a')
    if (row === undefined) {
      throw new Error('expected a row')
    }
    const winner = deliveries.claim(row, 'drain_1', 1_000)
    expect(winner).not.toBeNull()
    expect(deliveries.claim(row, 'drain_2', 1_000)).toBeNull()
    expect(deliveries.dispatching(row, 'session-1', null, 'claude')).toBe(false)
    if (winner === null) {
      throw new Error('expected a claim')
    }
    expect(deliveries.dispatching(winner, 'session-1', null, 'claude')).toBe(true)
    expect(deliveries.markUnknown(winner, 'timed-out')).toBe(true)
    expect(deliveries.ownerRetry(row.id)).toBe(true)
    let charged = 0
    expect(
      deliveries.accept(winner, { kind: 'host', clientMessageId: null }, () => charged++)
    ).toBe(false)
    expect(charged).toBe(0)
    expect(deliveries.get(row.id)).toMatchObject({ state: 'ready', attempts: 0 })
    expect(deliveries.get(row.id)?.submissionId).not.toBe(row.submissionId)
    database.close()
  })
})
