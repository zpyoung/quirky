import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotDefinition } from '../../shared/bots/bot-types'
import type { BotHandoffLineage } from '../../shared/bots/bot-handoff'
import { BotDatabase } from './bot-database'
import { BotLaunchNotStartedError, type BotReceiptLookup } from './bot-delivery-attempt'
import type { BotMercuryPort } from './bot-mercury-admission'
import type { MercuryProfileBlock } from '../../shared/mercury-profiles'
import { BotRuntime, type BotRuntimeDeps } from './bot-runtime'
import { BotStore } from './bot-store'
import { openAndDeliverBotItem } from './bot-workflow-item-open.test-fixture'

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
const lineage: BotHandoffLineage = { runId: 'wfr_1', stepId: 'hand', depth: 1 }
const request = {
  botId: bot.id,
  title: 'QRK-1 Flaky login',
  text: 'Look into the flaky login test.',
  externalKey: 'wfr_1/hand',
  attempt: 1,
  lineage
}

let home: string
let database: BotDatabase
let store: BotStore
let clock: number
let launched: string[]
let launchFails: boolean
let receipts: BotReceiptLookup['state']
let launches: { sessionId: string; operationId: string | null }[]
let sent: { sessionId: string; operationId: string | null }[]
/** A Mercury owner's own record of the prompts it admitted, or null for a Claude host. `silent`
 *  owners can't be asked; `record` owners answer from what they admitted. */
let owner: { admitted: Set<string>; answer: 'silent' | 'record' } | null

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'quirky-bot-workflow-delivery-'))
  database = new BotDatabase(':memory:')
  store = new BotStore(database)
  store.saveBot(bot)
  clock = 1_000_000
  launched = []
  launchFails = false
  receipts = 'accepted'
  launches = []
  sent = []
  owner = null
})

afterEach(async () => {
  database.close()
  await rm(home, { recursive: true, force: true })
})

/** A runtime on the shared store, as a host process would start one; a second is a restart. */
function startRuntime(extra: Partial<BotRuntimeDeps> = {}): BotRuntime {
  let session = launched.length
  return new BotRuntime({
    store,
    launcher: {
      ensureHome: async () => ({
        folderWorkspaceId: 'home',
        workspaceKey: 'folder:home',
        folderPath: home
      }),
      mintSessionId: () => `session-${++session}`,
      launch: async ({ sessionId, operationId }) => {
        if (launchFails) {
          throw new BotLaunchNotStartedError(new Error('the host refused the launch'))
        }
        launched.push(sessionId)
        launches.push({ sessionId, operationId: operationId ?? null })
        return { tabId: null }
      },
      send: async (sessionId, _text, _beforeRun, operationId) => {
        sent.push({ sessionId, operationId: operationId ?? null })
        if (operationId !== undefined) {
          owner?.admitted.add(operationId)
        }
        return true
      },
      close: async () => {},
      retireIdle: async () => {},
      lastReply: async () => null,
      sessionExists: async (sessionId) => launched.includes(sessionId),
      receipt: async (_sessionId, clientMessageId) => {
        const state =
          owner === null
            ? receipts
            : clientMessageId !== null && owner.admitted.has(clientMessageId)
              ? 'accepted'
              : owner.answer === 'silent'
                ? 'unknown'
                : 'absent'
        return state === 'accepted'
          ? { state, receipt: { kind: 'host', clientMessageId } }
          : { state }
      }
    },
    avatar: {
      logUpdate: () => {},
      raise: async () => {},
      orphaned: () => {},
      isLive: async () => false,
      cancelAsks: () => {}
    },
    toolProfile: () => {
      throw new Error('unexpected profile request')
    },
    toolFreeProfile: () => {
      throw new Error('unexpected profile request')
    },
    isBotHomeLocation: () => false,
    now: () => clock,
    warn: () => {},
    ...extra
  })
}

const delivery = (itemId: string) => store.workflow.info(itemId)?.delivery
const wakes = () => store.usage(bot.id).wakes

/** Queues the item while the bot is paused, so the drain is what sends it. */
async function queued(runtime: BotRuntime): Promise<string> {
  runtime.setPaused(bot.id, true)
  const { item, delivered } = await openAndDeliverBotItem(runtime, store, request)
  expect(delivered).toBe(false)
  expect(delivery(item.id)?.state).toBe('queued')
  runtime.setPaused(bot.id, false)
  return item.id
}

describe('workflow items on the durable delivery drain', () => {
  it('keeps a Mercury bot’s item waiting, never delivered, while admission refuses it', async () => {
    const refusals: string[] = []
    const mercury: BotMercuryPort = {
      engine: () => 'mercury',
      blocked: () => 'credential-missing',
      unattendedReady: () => true,
      refused: (_botId, reason) => refusals.push(reason)
    }
    // the budget would hold it, so admission alone stops it
    const runtime = startRuntime({
      mercury,
      deliveryBudget: { reserve: () => ({ ok: true }), commit: () => {}, release: () => {} }
    })

    const { item, delivered } = await openAndDeliverBotItem(runtime, store, request)
    expect(delivered).toBe(false)
    expect(delivery(item.id)?.state).toBe('queued')
    await runtime.flushSome(bot.id, 5)
    await openAndDeliverBotItem(runtime, store, request)

    expect(launched).toEqual([])
    expect(refusals).toContain('credential-missing')
    expect(delivery(item.id)?.state).toBe('queued')
    // one row, keyed by the item, still waiting to be admitted
    expect(runtime.deliveries.list(bot.id).map((row) => row.occurrenceKey)).toEqual([
      `workflow:${item.id}`
    ])
    expect(wakes()).toBe(0)
  })

  it('retries a launch the host refused under the ids it minted, and launches once', async () => {
    const runtime = startRuntime()
    const itemId = await queued(runtime)
    launchFails = true
    await runtime.flushSome(bot.id, 5)
    expect(launched).toEqual([])
    expect(delivery(itemId)).toMatchObject({ state: 'sending', sessionId: 'session-1' })

    launchFails = false
    clock += 24 * 60 * 60_000
    await runtime.flushSome(bot.id, 5)
    await runtime.flushSome(bot.id, 5)

    expect(launched).toEqual(['session-1'])
    expect(delivery(itemId)).toMatchObject({ state: 'delivered', sessionId: 'session-1' })
    expect(wakes()).toBe(1)
  })

  it('holds a launch whose acknowledgement was lost until a receipt after a restart proves it', async () => {
    receipts = 'unknown'
    const before = startRuntime()
    const itemId = await queued(before)
    await before.flushSome(bot.id, 5)

    // launched, but nothing proved the chat took it: not delivered, nothing charged, kept
    expect(launched).toEqual(['session-1'])
    expect(delivery(itemId)?.state).toBe('sending')
    expect(wakes()).toBe(0)
    expect(before.deliveries.list(bot.id, ['unknown'])).toHaveLength(1)

    receipts = 'accepted'
    const after = startRuntime()
    await after.drain.recover()
    await after.flushSome(bot.id, 5)

    expect(launched).toEqual(['session-1'])
    expect(delivery(itemId)).toMatchObject({ state: 'delivered', sessionId: 'session-1' })
    expect(wakes()).toBe(1)
    expect(after.deliveries.list(bot.id, ['unknown', 'ready', 'retry'])).toEqual([])
  })
})

describe('a Mercury workflow item whose first prompt is unproven', () => {
  let blocked: MercuryProfileBlock | null

  beforeEach(() => {
    blocked = null
  })

  /** A Mercury bot's runtime whose budget always holds; admission alone can refuse. */
  function mercuryRuntime(): BotRuntime {
    return startRuntime({
      mercury: {
        engine: () => 'mercury',
        blocked: () => blocked,
        unattendedReady: () => true,
        refused: () => {}
      },
      deliveryBudget: { reserve: () => ({ ok: true }), commit: () => {}, release: () => {} }
    })
  }

  /** Launched by the drain, then the owner couldn't say whether it admitted the first prompt. */
  async function launchedUnproven(): Promise<{ itemId: string; firstPrompt: string }> {
    owner = { admitted: new Set(), answer: 'silent' }
    const runtime = mercuryRuntime()
    const { item, delivered } = await openAndDeliverBotItem(runtime, store, request)
    expect(delivered).toBe(false)
    await runtime.flushSome(bot.id, 5)
    expect(launched).toEqual(['session-1'])
    expect(delivery(item.id)?.state).toBe('sending')
    expect(wakes()).toBe(0)
    expect(runtime.deliveries.list(bot.id, ['unknown'])).toHaveLength(1)
    const firstPrompt = launches[0]?.operationId ?? ''
    expect(firstPrompt).not.toBe('')
    return { itemId: item.id, firstPrompt }
  }

  /** The owner now answers that it never admitted the first prompt, so the row may go again. */
  async function provenUnsent(): Promise<BotRuntime> {
    if (owner) {
      owner.answer = 'record'
    }
    const runtime = mercuryRuntime()
    await runtime.drain.recover()
    expect(runtime.deliveries.list(bot.id, ['retry'])).toHaveLength(1)
    clock += 24 * 60 * 60_000
    return runtime
  }

  it('stays held across restarts while the receipt is missing, then counts once when it arrives', async () => {
    const { itemId, firstPrompt } = await launchedUnproven()

    const restarted = mercuryRuntime()
    await restarted.drain.recover()
    await restarted.flushSome(bot.id, 5)
    expect(delivery(itemId)?.state).toBe('sending')
    expect(restarted.deliveries.list(bot.id, ['unknown'])).toHaveLength(1)
    expect(wakes()).toBe(0)

    owner?.admitted.add(firstPrompt)
    const later = mercuryRuntime()
    await later.drain.recover()
    await later.flushSome(bot.id, 5)

    expect(delivery(itemId)).toMatchObject({ state: 'delivered', sessionId: 'session-1' })
    expect(wakes()).toBe(1)
    expect(launched).toEqual(['session-1'])
    expect(sent).toEqual([])
  })

  it('sends the first prompt again into the same chat under its own identity once it is proven unsent', async () => {
    const { itemId, firstPrompt } = await launchedUnproven()
    const runtime = await provenUnsent()

    await runtime.flushSome(bot.id, 5)
    await runtime.flushSome(bot.id, 5)

    expect(launched).toEqual(['session-1'])
    expect(sent).toEqual([{ sessionId: 'session-1', operationId: firstPrompt }])
    expect(delivery(itemId)).toMatchObject({ state: 'delivered', sessionId: 'session-1' })
    expect(wakes()).toBe(1)
  })

  it('holds the item when its chat no longer matches the session the first prompt went to', async () => {
    const { itemId } = await launchedUnproven()
    const runtime = await provenUnsent()
    const chatId = delivery(itemId)?.chatId ?? ''
    launched.push('session-x')
    store.workflow.setDelivery(itemId, { state: 'sending', sessionId: 'session-x', chatId })

    await runtime.flushSome(bot.id, 5)

    expect(sent).toEqual([])
    expect(launched).toEqual(['session-1', 'session-x'])
    expect(delivery(itemId)?.state).toBe('sending')
    expect(runtime.deliveries.list(bot.id).map((row) => row.reason)).toEqual([
      'refused:workflow-launch-unproven'
    ])
    expect(wakes()).toBe(0)
  })

  it('sends nothing again for a profile whose key was revoked, even once the prompt is proven unsent', async () => {
    const { itemId } = await launchedUnproven()
    blocked = 'credential-rejected'
    const runtime = await provenUnsent()

    await runtime.flushSome(bot.id, 5)

    expect(sent).toEqual([])
    expect(launched).toEqual(['session-1'])
    expect(delivery(itemId)?.state).toBe('sending')
    expect(runtime.deliveries.list(bot.id).map((row) => row.reason)).toEqual([
      'refused:credential-rejected'
    ])
    expect(wakes()).toBe(0)
  })
})
