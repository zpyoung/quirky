import { rm } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotItem } from '../../shared/bots/bot-types'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import { BotAsks } from './bot-asks'
import { createSoulWorld, testBot, type SoulWorld } from './bot-soul.test-fixture'

// a paused bot keeps its deliveries queued, so each can be counted
const bot = testBot({ paused: true })

let world: SoulWorld
let askDb: AskDb
let warnings: string[]

beforeEach(async () => {
  world = await createSoulWorld([bot])
  askDb = new AskDb(':memory:')
  warnings = []
  vi.useFakeTimers()
})

afterEach(async () => {
  vi.useRealTimers()
  askDb.close()
  await rm(world.profileDirectory, { recursive: true, force: true })
})

function needsYouItem(number: number): BotItem {
  const item: BotItem = {
    id: `item-${number}`,
    botId: bot.id,
    number,
    title: `Item ${number}`,
    askedBy: 'owner',
    status: 'needs-you',
    waitingOn: null,
    question: 'Which color?',
    chatId: null,
    turns: 0,
    rewakes: 0,
    cappedAt: null,
    closeNote: null,
    createdAt: 1,
    updatedAt: 1,
    closedAt: null
  }
  world.store.saveItem(item)
  return item
}

/** The registry and bot asks of one app run; both databases outlive it. */
function appRun(): { registry: AskRegistry; asks: BotAsks } {
  const registry = new AskRegistry(askDb)
  const asks = new BotAsks(
    world.runtime,
    () => registry,
    (message) => warnings.push(message)
  )
  return { registry, asks }
}

const askColor = (asks: BotAsks, item: BotItem) =>
  asks.ask({ bot, item, question: 'Which color?', options: [], reason: 'question' })

const answerWith = (registry: AskRegistry, askId: string, value: string) =>
  registry.answer(askId, { answer: { value, source: 'input' } }, [])

const settle = () => vi.advanceTimersByTimeAsync(10)

const delivered = () =>
  world.runtime.deliveries.list(bot.id).map(({ occurrenceKey }) => occurrenceKey)

it('delivers an answer given after a restart but before bot asks start, and leaves open asks waiting', async () => {
  const early = needsYouItem(1)
  const later = needsYouItem(2)
  const before = appRun()
  const { askId: earlyAsk } = await askColor(before.asks, early)
  const { askId: laterAsk } = await askColor(before.asks, later)

  const { registry, asks } = appRun()
  expect(answerWith(registry, earlyAsk, 'Blue')).toEqual({ committed: true })
  asks.start()
  await settle()

  expect(delivered()).toEqual([`answer:${earlyAsk}`])
  expect(world.runtime.deliveries.list(bot.id)[0]?.trigger?.text).toContain('Blue')
  expect(asks.openAsks(early.id)).toEqual([])
  expect(world.store.getItem(early.id)?.status).toBe('working')
  expect(asks.openAsks(later.id)).toEqual([laterAsk])
  expect(world.store.getItem(later.id)?.status).toBe('needs-you')

  answerWith(registry, laterAsk, 'Green')
  await settle()

  expect(delivered()).toEqual([`answer:${laterAsk}`, `answer:${earlyAsk}`])
  expect(asks.openAsks(later.id)).toEqual([])
  expect(world.store.getItem(later.id)?.status).toBe('working')
  expect(warnings).toEqual([])
  asks.dispose()
})

it('frees an item and wakes its bot when the lost answer is past the ask history retention', async () => {
  const item = needsYouItem(1)
  const before = appRun()
  const { askId } = await askColor(before.asks, item)
  answerWith(before.registry, askId, 'Blue')
  askDb.purgeStaleTerminalRows(new Date(Date.now() + 48 * 60 * 60_000).toISOString())

  const { asks } = appRun()
  asks.start()
  await settle()

  expect(asks.openAsks(item.id)).toEqual([])
  expect(delivered()).toEqual([`answer:${askId}`])
  expect(world.runtime.deliveries.list(bot.id)[0]?.trigger?.text).toContain('no answer reached you')
  expect(world.store.getItem(item.id)?.status).toBe('working')
  expect(warnings).toEqual([])
  asks.dispose()
})
