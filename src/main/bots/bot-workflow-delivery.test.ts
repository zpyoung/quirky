import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotDefinition } from '../../shared/bots/bot-types'
import type { WorkflowLineage } from '../../shared/issues/workflows/workflow-run-types'
import { BotDatabase } from './bot-database'
import { BotLaunchNotStartedError, type BotReceiptLookup } from './bot-delivery-attempt'
import type { BotMercuryPort } from './bot-mercury-admission'
import { BotRuntime, type BotRuntimeDeps } from './bot-runtime'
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
const lineage: WorkflowLineage = { runId: 'wfr_1', stepId: 'hand', depth: 1 }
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

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'quirky-bot-workflow-delivery-'))
  database = new BotDatabase(':memory:')
  store = new BotStore(database)
  store.saveBot(bot)
  clock = 1_000_000
  launched = []
  launchFails = false
  receipts = 'accepted'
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
      launch: async ({ sessionId }) => {
        if (launchFails) {
          throw new BotLaunchNotStartedError(new Error('the host refused the launch'))
        }
        launched.push(sessionId)
        return { tabId: null }
      },
      send: async () => true,
      close: async () => {},
      retireIdle: async () => {},
      lastReply: async () => null,
      sessionExists: async (sessionId) => launched.includes(sessionId),
      receipt: async (_sessionId, clientMessageId) =>
        receipts === 'accepted'
          ? { state: 'accepted', receipt: { kind: 'host', clientMessageId } }
          : { state: receipts }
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
  const { item, delivered } = await runtime.openItemForWorkflow(request)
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

    const { item, delivered } = await runtime.openItemForWorkflow(request)
    expect(delivered).toBe(false)
    expect(delivery(item.id)?.state).toBe('queued')
    await runtime.flushSome(bot.id, 5)
    await runtime.openItemForWorkflow(request)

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
