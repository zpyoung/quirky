import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BOT_ITEM_TURN_CAP } from '../../shared/bots/bot-limits'
import type { BotItem } from '../../shared/bots/bot-types'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import { BotAsks } from './bot-asks'
import { BotDatabase } from './bot-database'
import { BOT_DELIVERY_REFUSAL_RECHECK_MS } from './bot-delivery-drain'
import { BOT_DELIVERY_PENDING_MAX } from './bot-delivery-store'
import { BotRuntime } from './bot-runtime'
import { testBot } from './bot-soul.test-fixture'
import { BotStore } from './bot-store'
import { BotVerbRunner } from './bot-verb-runner'

const bot = testBot()

let home: string
let database: BotDatabase
let askDb: AskDb
let registry: AskRegistry
let store: BotStore
let runtime: BotRuntime
let asks: BotAsks
let sends: string[]
let sessionId: string
let itemId: string
let logs: Record<string, unknown>[]
/** The bot's Mercury profile, or null while it runs on Claude. */
let profile: { unattendedReady: boolean } | null
let aheadMs: number

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'quirky-bot-asks-'))
  database = new BotDatabase(':memory:')
  askDb = new AskDb(':memory:')
  registry = new AskRegistry(askDb)
  store = new BotStore(database)
  store.saveBot(bot)
  sends = []
  logs = []
  profile = null
  aheadMs = 0
  let minted = 0
  runtime = new BotRuntime({
    store,
    launcher: {
      ensureHome: async () => ({
        folderWorkspaceId: 'bot-home',
        workspaceKey: 'folder:bot-home',
        folderPath: home
      }),
      mintSessionId: () => `session-${++minted}`,
      launch: async () => ({ tabId: null }),
      send: async (_sessionId, text) => {
        sends.push(text)
        return true
      },
      close: async () => {},
      retireIdle: async () => {},
      lastReply: async () => null
    },
    avatar: {
      logUpdate: (_botId, body) => logs.push(body),
      raise: async (input) => {
        await asks.ask(input)
      },
      orphaned: () => {},
      isLive: async () => false,
      cancelAsks: (itemIds) => itemIds.forEach((id) => asks.cancelForItem(id))
    },
    toolProfile: () => {
      throw new Error('unexpected profile request')
    },
    toolFreeProfile: () => {
      throw new Error('unexpected profile request')
    },
    isBotHomeLocation: () => false,
    mercury: {
      engine: () => (profile === null ? 'claude' : 'mercury'),
      blocked: () => null,
      unattendedReady: () => profile?.unattendedReady === true,
      refused: () => {}
    },
    deliveryBudget: { reserve: () => ({ ok: true }), commit: () => {}, release: () => {} },
    now: () => Date.now() + aheadMs
  })
  asks = new BotAsks(
    runtime,
    () => registry,
    () => {}
  )
  asks.start()
  itemId = store.openItem({
    botId: bot.id,
    title: 'Check release',
    askedBy: 'owner',
    status: 'working',
    chatId: null
  }).id
  const chat = await runtime.deliver({
    botId: bot.id,
    kind: 'avatar',
    title: 'Check release',
    askedBy: 'avatar',
    itemId,
    text: 'Track the release'
  })
  if (!chat?.sessionId) {
    throw new Error('Expected a running bot chat')
  }
  sessionId = chat.sessionId
})

afterEach(async () => {
  asks.dispose()
  askDb.close()
  database.close()
  await rm(home, { recursive: true, force: true })
})

async function botRuns(verb: string, args: Record<string, unknown>): Promise<void> {
  const role = runtime.roleOf(sessionId)
  if (role === null) {
    throw new Error('Expected a bot chat')
  }
  await new BotVerbRunner(runtime, asks, () => {}).gatePort().run(verb, args, {
    ...role,
    sessionId
  })
}

/** Raises a card through `raise` and returns the ask it opened. */
async function cardFrom(raise: () => Promise<unknown>): Promise<string> {
  await raise()
  const askId = asks.openAsks(itemId).at(-1)
  if (askId === undefined) {
    throw new Error('Expected an open question')
  }
  return askId
}

const askCard = (question: string) =>
  cardFrom(() => botRuns('bot_ask', { itemId, question, options: ['Yes', 'No'] }))

const capCard = () =>
  cardFrom(async () => {
    for (let turn = 0; turn < BOT_ITEM_TURN_CAP; turn++) {
      runtime.onTurnCompleted(sessionId)
    }
    await runtime.flushSome(bot.id, 1)
  })

/** The follow-up the scheduler raises when a wait expires. */
const expiredWaitCard = () =>
  cardFrom(async () => {
    await botRuns('bot_wait', { itemId, note: 'CI finishes' })
    const waiting = store.getItem(itemId)
    if (waiting === null) {
      throw new Error('Expected a waiting item')
    }
    const question = 'Wait expired after 7 days: CI finishes'
    const expired: BotItem = { ...waiting, status: 'needs-you', question }
    store.saveItem(expired)
    await runtime.raise(bot, expired, question, 'expired')
  })

const answer = (askId: string, value: string) =>
  registry.answer(askId, { answer: { value, source: 'option' } }, [])

const item = (): BotItem | null => store.getItem(itemId)
const activity = (kind: string) =>
  store.listActivity(itemId).flatMap((entry) => (entry.kind === kind ? [entry.text] : []))

it('delivers every answer when a bot has two questions open on one item', async () => {
  const first = await askCard('Ship it?')
  const second = await askCard('Tag it?')

  answer(second, 'No')
  await vi.waitFor(() => expect(sends).toHaveLength(1))
  expect(item()).toMatchObject({ status: 'needs-you', question: 'Ship it?' })

  answer(first, 'Yes')
  await vi.waitFor(() => expect(sends).toHaveLength(2))
  expect(sends).toEqual([expect.stringMatching(/\nNo$/), expect.stringMatching(/\nYes$/)])
  expect(item()).toMatchObject({ status: 'working', question: null })
})

const resumes: [string, (capAskId: string) => unknown][] = [
  ['its card', (capAskId) => answer(capAskId, 'Resume')],
  ['the app', () => runtime.resumeAndWake(itemId)]
]

it.each(resumes)(
  'holds an answer to a capped item until it resumes from %s',
  async (_from, resume) => {
    const question = await askCard('Ship it?')
    const cap = await capCard()

    answer(question, 'Yes')
    await vi.waitFor(() => expect(activity('answered')).toEqual(['Yes']))
    expect(item()).toMatchObject({ status: 'needs-you', cappedAt: expect.any(Number) })

    await resume(cap)
    await vi.waitFor(() => expect(sends).toHaveLength(1))
    expect(sends[0]).toMatch(/resumed item .*\n.*answered your questions.*\nYes$/)
    expect(item()).toMatchObject({ status: 'working', cappedAt: null, turns: 0 })
  }
)

it.each(resumes)(
  'keeps the wake of an item resumed from %s until its Mercury profile is ready',
  async (_from, resume) => {
    const question = await askCard('Ship it?')
    const cap = await capCard()
    answer(question, 'Yes')
    await vi.waitFor(() => expect(activity('answered')).toEqual(['Yes']))

    profile = { unattendedReady: false }
    await resume(cap)
    await vi.waitFor(() => expect(item()).toMatchObject({ status: 'working', cappedAt: null }))
    expect(await runtime.flushSome(bot.id, 1)).toBe(0)
    expect(runtime.deliveries.pendingCount(bot.id)).toBe(1)
    expect(sends).toEqual([])

    profile = { unattendedReady: true }
    aheadMs = BOT_DELIVERY_REFUSAL_RECHECK_MS + 60_000
    expect(await runtime.flushSome(bot.id, 1)).toBe(1)
    expect(sends).toEqual([
      expect.stringMatching(/resumed item .*\n.*answered your questions.*\nYes$/)
    ])
  }
)

it('leaves an item capped while its bot has no room for the wake, then resumes it with only your answers', async () => {
  const question = await askCard('Ship it?')
  const cap = await capCard()
  answer(question, 'Yes')
  await vi.waitFor(() => expect(activity('answered')).toEqual(['Yes']))
  for (let wake = 0; wake < BOT_DELIVERY_PENDING_MAX; wake++) {
    runtime.deliveries.intake({
      botId: bot.id,
      occurrenceKey: `wait:${wake}`,
      source: 'wait',
      trigger: { botId: bot.id, kind: 'timer', askedBy: 'timer', title: 'Timer', text: 'Wake' }
    })
  }

  answer(cap, 'Resume')
  await vi.waitFor(() =>
    expect(logs).toContainEqual({ event: 'delivery-full', title: 'Check release' })
  )
  expect(item()).toMatchObject({ status: 'needs-you', cappedAt: expect.any(Number) })

  runtime.deliveries.cancelWaiting(bot.id, 'discarded', () => true)
  expect(await runtime.resumeAndWake(itemId)).toMatchObject({ status: 'working', cappedAt: null })
  expect(sends).toEqual([expect.stringMatching(/answered your questions.*\nYes$/)])
})

it('cancels a capped item from its card after another question was answered', async () => {
  const question = await askCard('Ship it?')
  const cap = await capCard()

  answer(question, 'Yes')
  await vi.waitFor(() => expect(activity('answered')).toEqual(['Yes']))
  answer(cap, 'Cancel')
  await vi.waitFor(() => expect(activity('journal')).toHaveLength(1))

  expect(item()).toMatchObject({ status: 'canceled' })
  expect(sends).toEqual([])
})

it('delivers the answer to an item that went on to wait', async () => {
  const question = await askCard('Ship it?')
  await botRuns('bot_wait', { itemId, note: 'CI finishes' })

  answer(question, 'Yes')
  await vi.waitFor(() => expect(sends).toHaveLength(1))
  expect(item()).toMatchObject({ status: 'working', waitingOn: null, waitingSince: null })
})

it('ignores an answer that lands as its item closes', async () => {
  const question = await askCard('Ship it?')

  answer(question, 'Yes')
  await runtime.closeItem(itemId, 'done', 'Shipped')

  expect(item()).toMatchObject({ status: 'done' })
  expect(activity('answered')).toEqual([])
  expect(sends).toEqual([])
})

it.each([
  ['question', () => askCard('Ship it?')],
  ['expired wait', expiredWaitCard]
])('frees the item and wakes the bot when its %s is declined', async (_kind, card) => {
  registry.cancel(await card(), 'user')
  await vi.waitFor(() => expect(sends).toHaveLength(1))

  expect(sends[0]).toMatch(/no answer reached you/)
  expect(activity('note')).toContain('Question declined')
  expect(activity('answered')).toEqual([])
  expect(item()).toMatchObject({
    status: 'working',
    question: null,
    waitingOn: null,
    waitingSince: null
  })
})

it('keeps the item in Needs you when one of its two questions is declined', async () => {
  await askCard('Ship it?')
  registry.cancel(await askCard('Tag it?'), 'user')
  await vi.waitFor(() => expect(sends).toHaveLength(1))

  expect(sends[0]).toMatch(/no answer reached you/)
  expect(item()).toMatchObject({ status: 'needs-you', question: 'Ship it?' })
})

it('leaves a capped item paused when its questions are declined', async () => {
  const question = await askCard('Ship it?')
  const cap = await capCard()

  registry.cancel(question, 'user')
  registry.cancel(cap, 'user')
  await vi.waitFor(() =>
    expect(activity('note')).toEqual(['Question declined', 'Question declined'])
  )
  expect(item()).toMatchObject({ status: 'needs-you', cappedAt: expect.any(Number) })

  await runtime.resumeAndWake(itemId)
  await vi.waitFor(() => expect(sends).toHaveLength(1))
  expect(sends).toEqual([expect.stringMatching(/resumed item .*Carry on\.\]$/)])
})
