import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { decideEffect } from '../../packages/plugin-sdk/effect-receipts'
import { EFFECT_DECISION_FIXTURES } from '../../packages/plugin-sdk/effect-receipts-fixtures'
import { BOT_DELIVERY_MAX_ATTEMPTS } from '../../shared/bots/bot-delivery-types'
import { BOT_CHAT_IDLE_MS } from '../../shared/bots/bot-limits'
import type { BotDefinition } from '../../shared/bots/bot-types'
import type { MercuryProfileBlock } from '../../shared/mercury-profiles'
import type { MercuryDispatchOrigin } from '../mercury/mercury-dispatch-origins'
import { BotDatabase } from './bot-database'
import type { BotReceiptLookup } from './bot-delivery-attempt'
import { botDeliveryView } from './bot-delivery-rows'
import type { BotMercuryPort } from './bot-mercury-admission'
import { BotRuntime } from './bot-runtime'
import { BotScheduler } from './bot-scheduler'
import { deliverBotOccurrence } from './bot-delivery-occurrence'
import { BotStore } from './bot-store'

const TICK_MS = 60_000

function botDefinition(id: string, patch: Partial<BotDefinition> = {}): BotDefinition {
  return {
    id,
    name: id,
    instructions: 'Keep the release moving.',
    channels: ['home'],
    schedule: null,
    template: null,
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    ...patch
  }
}

type Behavior = 'ok' | 'reject' | 'hang' | 'admit-then-hang'

/**
 * A deterministic host: it records each chat it launched and each send it took, as the host's
 * journal would, and answers receipts from that record. A bot's behavior decides whether its
 * launches are taken, refused before anything is recorded, or never answered.
 */
class FakeHost {
  readonly behavior = new Map<string, Behavior>()
  readonly launched = new Map<string, string>()
  readonly sentOps = new Set<string>()
  readonly titles: string[] = []
  readonly origins: (MercuryDispatchOrigin | undefined)[] = []
  rejected = 0
  receiptAnswer: ((sessionId: string) => BotReceiptLookup | null) | null = null
  /** Sessions whose receipt lookup never answers, as a stuck owner's would not. */
  readonly stalled = new Set<string>()
  /** Sessions with a turn Mercury lost track of, which refuse every send but yours. */
  readonly lostTurns = new Set<string>()
  /** The lost turns are found out only once a send was refused, as when the owner dies under it. */
  lostTurnsSeenAfterSend = false
  private minted = 0

  launcher(home: string) {
    return {
      ensureHome: async (bot: BotDefinition) => ({
        folderWorkspaceId: bot.id,
        workspaceKey: `folder:${bot.id}` as const,
        folderPath: home
      }),
      mintSessionId: () => `session-${++this.minted}`,
      launch: async (args: {
        home: { folderWorkspaceId: string }
        sessionId: string
        title: string
        origin?: MercuryDispatchOrigin
      }) => {
        this.origins.push(args.origin)
        const behavior = this.behavior.get(args.home.folderWorkspaceId) ?? 'ok'
        if (behavior === 'reject') {
          this.rejected += 1
          throw new Error('provider refused the launch')
        }
        if (behavior === 'hang') {
          return new Promise<{ tabId: null }>(() => {})
        }
        this.launched.set(args.sessionId, args.home.folderWorkspaceId)
        this.titles.push(args.title)
        if (behavior === 'admit-then-hang') {
          return new Promise<{ tabId: null }>(() => {})
        }
        return { tabId: null }
      },
      send: async (sessionId: string, _text: string, _before?: () => void, op?: string) => {
        const bot = this.launched.get(sessionId)
        if (bot === undefined || this.lostTurns.has(sessionId)) {
          this.lostTurnsSeenAfterSend = false
          return false
        }
        if (op !== undefined) {
          this.sentOps.add(op)
        }
        return true
      },
      receipt: async (sessionId: string, clientMessageId: string | null) => {
        if (this.stalled.has(sessionId)) {
          return new Promise<BotReceiptLookup>(() => {})
        }
        const answer = this.receiptAnswer?.(sessionId)
        if (answer) {
          return answer
        }
        const taken =
          clientMessageId === null
            ? this.launched.has(sessionId)
            : this.sentOps.has(clientMessageId)
        return taken
          ? ({ state: 'accepted', receipt: { kind: 'host', clientMessageId } } as const)
          : ({ state: 'absent' } as const)
      },
      holdsLostTurn: async (sessionId: string) =>
        !this.lostTurnsSeenAfterSend && this.lostTurns.has(sessionId),
      close: async () => {},
      retireIdle: async (_id: string, retire: () => boolean) => {
        retire()
      },
      lastReply: async () => null
    }
  }
}

let now: number
let home: string
let database: BotDatabase
let store: BotStore
let host: FakeHost
let refusals: string[]

type RuntimeOptions = { mercury?: BotMercuryPort; turnTimeoutMs?: number }

function deps(options: RuntimeOptions = {}) {
  return {
    store,
    now: () => now,
    launcher: host.launcher(home),
    avatar: {
      logUpdate: () => {},
      raise: async () => {},
      orphaned: () => {},
      isLive: async () => false,
      cancelAsks: () => {}
    },
    toolProfile: () => {
      throw new Error('unexpected tool profile')
    },
    toolFreeProfile: () => {
      throw new Error('unexpected tool-free profile')
    },
    isBotHomeLocation: () => false,
    deliveryTurnTimeoutMs: options.turnTimeoutMs ?? 50,
    deliveryReceiptTimeoutMs: 50,
    ...(options.mercury ? { mercury: options.mercury } : {}),
    warn: () => {}
  }
}

const LEASE_EXPIRED_MS = 121_000

function makeRuntime(options: RuntimeOptions = {}) {
  return new BotRuntime(deps(options))
}

function scheduler(runtime: BotRuntime): BotScheduler {
  return new BotScheduler({ runtime, now: () => now, warn: () => {} })
}

function addBot(bot: BotDefinition): void {
  store.saveBot(bot)
  // nightly tidy-ups are already done, so a pass launches only deliveries
  store.setSetting(`tidy:${bot.id}`, {
    lastSlot: Date.parse('2027-01-01Z'),
    lastResult: 'unchanged'
  })
}

function addReminder(botId: string, id: string, dueAt: number): void {
  store.saveWait({
    id,
    botId,
    itemId: null,
    chatId: null,
    kind: 'reminder',
    note: `Reminder ${id}`,
    dueAt,
    expiryOnly: false,
    state: 'pending',
    createdAt: now,
    firedAt: null
  })
}

function states(runtime: BotRuntime, botId: string): string[] {
  return runtime.deliveries.list(botId).map(({ state }) => state)
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200 && !check(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  if (!check()) {
    throw new Error(`timed out waiting for ${what}`)
  }
}

beforeEach(async () => {
  now = Date.parse('2026-12-01T10:00:00Z')
  home = await mkdtemp(join(tmpdir(), 'quirky-bot-delivery-'))
  database = new BotDatabase(':memory:')
  store = new BotStore(database, () => now)
  host = new FakeHost()
  refusals = []
})

afterEach(async () => {
  database.close()
  await rm(home, { recursive: true, force: true })
})

describe('fair delivery', () => {
  it.each(['reject', 'hang'] as const)(
    'a bot whose every launch is %s neither starves a healthy bot nor upkeep, and spends no wake',
    async (behavior) => {
      const runtime = makeRuntime()
      const pass = scheduler(runtime)
      addBot(botDefinition('bot-a'))
      addBot(botDefinition('bot-b'))
      host.behavior.set('bot-a', behavior)
      for (const at of [now, now + TICK_MS, now + 2 * TICK_MS]) {
        addReminder('bot-a', `a-${at}`, at)
        addReminder('bot-b', `b-${at}`, at)
      }
      // tidy-up is due for B, so upkeep has visible work in every pass
      store.setSetting('tidy:bot-b', { lastSlot: 0, lastResult: 'unchanged' })
      for (let tick = 0; tick < 3; tick += 1) {
        await pass.tick()
        now += TICK_MS
      }
      expect(host.titles.filter((title) => title.startsWith('bot-b · Reminder'))).toHaveLength(3)
      expect(host.titles).toContain('bot-b · Tidy-up')
      expect(store.usage('bot-b').wakes).toBe(3)
      expect(store.usage('bot-a').wakes).toBe(0)
      const held = runtime.deliveries.list('bot-a')
      expect(held.some(({ state }) => state === 'accepted')).toBe(false)
      if (behavior === 'reject') {
        expect(held.every(({ state }) => state === 'retry' || state === 'ready')).toBe(true)
        expect(Math.max(...held.map(({ attempts }) => attempts))).toBeLessThan(
          BOT_DELIVERY_MAX_ATTEMPTS
        )
      } else {
        // a stalled attempt might have run, so it holds its chat and is never sent again
        expect(held.filter(({ state }) => state === 'unknown')).toHaveLength(1)
        expect(runtime.drain.isInflight('bot-a')).toBe(true)
      }
    }
  )

  it('charges an item one rewake and one wake after ten failed launches and two owner retries', async () => {
    const runtime = makeRuntime()
    const pass = scheduler(runtime)
    addBot(botDefinition('bot-a'))
    const item = store.openItem({
      botId: 'bot-a',
      title: 'Release',
      askedBy: 'owner',
      status: 'waiting',
      chatId: null
    })
    store.saveWait({
      id: 'w1',
      botId: 'bot-a',
      itemId: item.id,
      chatId: null,
      kind: 'wait',
      note: 'CI result',
      dueAt: now,
      expiryOnly: false,
      state: 'pending',
      createdAt: now,
      firedAt: null
    })
    host.behavior.set('bot-a', 'reject')
    let retries = 0
    while (host.rejected < 10) {
      await pass.tick()
      now += 16 * TICK_MS
      const [row] = runtime.deliveries.list('bot-a')
      if (row?.state === 'dead') {
        expect(row.reason).toBe('provider refused the launch')
        expect(runtime.decideDelivery('bot-a', row.id, 'retry')).toBe(true)
        retries += 1
      }
    }
    expect(retries).toBe(2)
    expect(store.usage('bot-a').wakes).toBe(0)
    expect(store.getItem(item.id)?.rewakes).toBe(0)
    host.behavior.set('bot-a', 'ok')
    await pass.tick()
    await pass.tick()
    const [row] = runtime.deliveries.list('bot-a', ['accepted'])
    expect(row?.receipt).toEqual({ kind: 'host', clientMessageId: null })
    expect(store.usage('bot-a').wakes).toBe(1)
    expect(store.getItem(item.id)?.rewakes).toBe(1)
    expect(host.titles).toEqual(['bot-a · Release'])
  })
})

describe('crash recovery', () => {
  it('sends once a delivery claimed by a process that died before submitting', async () => {
    addBot(botDefinition('bot-a'))
    const trigger = {
      botId: 'bot-a',
      kind: 'timer',
      askedBy: 'timer',
      title: 'Morning check',
      text: 'Check the release'
    } as const
    const dead = makeRuntime()
    expect(
      dead.deliveries.intake({ botId: 'bot-a', occurrenceKey: 'wait:w1', source: 'wait', trigger })
    ).toBe('admitted')
    const [waiting] = dead.deliveries.list('bot-a')
    expect(dead.deliveries.claim(waiting ?? never(), 'drain_gone', 120_000)).not.toBeNull()

    const restarted = makeRuntime()
    const pass = scheduler(restarted)
    // the other drain's lease is honoured until it runs out
    await pass.tick()
    expect(restarted.deliveries.get(waiting?.id ?? '')?.state).toBe('leased')
    now += LEASE_EXPIRED_MS
    await pass.tick()
    expect(restarted.deliveries.get(waiting?.id ?? '')).toMatchObject({
      state: 'retry',
      reason: 'interrupted'
    })
    expect(host.launched.size).toBe(0)
    now += 2 * TICK_MS
    await pass.tick()
    await pass.tick()
    expect(restarted.deliveries.get(waiting?.id ?? '')?.state).toBe('accepted')
    expect(host.launched.size).toBe(1)
    expect(store.usage('bot-a').wakes).toBe(1)
    expect(
      restarted.deliveries.intake({
        botId: 'bot-a',
        occurrenceKey: 'wait:w1',
        source: 'wait',
        trigger
      })
    ).toBe('duplicate')
  })

  it('leaves a second live drain’s send alone until its lease runs out, then adopts its receipt once', async () => {
    addBot(botDefinition('bot-a'))
    addReminder('bot-a', 'r1', now)
    host.behavior.set('bot-a', 'admit-then-hang')
    const crashed = makeRuntime({ turnTimeoutMs: 10 * 60_000 })
    void scheduler(crashed).tick()
    await until(() => host.launched.size === 1, 'the host taking the launch')
    const [inflight] = crashed.deliveries.list('bot-a')
    expect(inflight?.state).toBe('dispatching')
    expect(store.usage('bot-a').wakes).toBe(0)

    host.behavior.set('bot-a', 'ok')
    const restarted = makeRuntime()
    const pass = scheduler(restarted)
    await pass.tick()
    expect(restarted.deliveries.list('bot-a')[0]).toMatchObject({
      state: 'dispatching',
      leaseOwner: crashed.drain.owner
    })
    now += LEASE_EXPIRED_MS
    await pass.tick()
    await pass.tick()
    const [settled] = restarted.deliveries.list('bot-a', ['accepted'])
    expect(settled).toMatchObject({ state: 'accepted', attempts: 1 })
    expect(settled?.receipt).toEqual({ kind: 'host', clientMessageId: null })
    expect(host.launched.size).toBe(1)
    expect(store.usage('bot-a').wakes).toBe(1)
  })

  it('holds a send no receipt can prove as unknown until you decide, and charges it once', async () => {
    addBot(botDefinition('bot-a'))
    addReminder('bot-a', 'r1', now)
    host.behavior.set('bot-a', 'admit-then-hang')
    const crashed = makeRuntime({ turnTimeoutMs: 10 * 60_000 })
    void scheduler(crashed).tick()
    await until(() => host.launched.size === 1, 'the host taking the launch')
    host.receiptAnswer = () => ({ state: 'unknown' })
    host.behavior.set('bot-a', 'ok')
    now += LEASE_EXPIRED_MS
    const restarted = makeRuntime()
    const pass = scheduler(restarted)
    for (let tick = 0; tick < 3; tick += 1) {
      await pass.tick()
      now += 30 * TICK_MS
    }
    const [held] = restarted.deliveries.list('bot-a')
    expect(held?.state).toBe('unknown')
    expect(botDeliveryView(held ?? never())).toMatchObject({ state: 'unknown', availableAt: null })
    expect(host.launched.size).toBe(1)
    expect(restarted.decideDelivery('bot-a', held?.id ?? '', 'confirm')).toBe(true)
    expect(restarted.decideDelivery('bot-a', held?.id ?? '', 'confirm')).toBe(false)
    expect(restarted.deliveries.get(held?.id ?? '')?.receipt).toEqual({ kind: 'owner' })
    expect(store.usage('bot-a').wakes).toBe(1)
  })

  it('bounds a stalled receipt lookup so one stuck bot can’t hold up recovery or other bots', async () => {
    addBot(botDefinition('bot-a'))
    addBot(botDefinition('bot-b'))
    addReminder('bot-a', 'r1', now)
    host.behavior.set('bot-a', 'admit-then-hang')
    const crashed = makeRuntime({ turnTimeoutMs: 10 * 60_000 })
    void scheduler(crashed).tick()
    await until(() => host.launched.size === 1, 'the host taking the launch')
    for (const sessionId of host.launched.keys()) {
      host.stalled.add(sessionId)
    }
    now += LEASE_EXPIRED_MS
    addReminder('bot-b', 'r2', now)
    const restarted = makeRuntime()
    await scheduler(restarted).tick()
    expect(restarted.deliveries.list('bot-a')[0]).toMatchObject({
      state: 'unknown',
      reason: 'receipt-timeout'
    })
    expect(host.titles).toContain('bot-b · Reminder r2')
    expect(host.launched.size).toBe(2)
  })

  it('leaves an accepted delivery alone after a restart', async () => {
    addBot(botDefinition('bot-a'))
    addReminder('bot-a', 'r1', now)
    await scheduler(makeRuntime()).tick()
    await scheduler(makeRuntime()).tick()
    expect(host.launched.size).toBe(1)
    expect(store.usage('bot-a').wakes).toBe(1)
  })
})

describe('shared effect receipt decisions', () => {
  // Bots resends only what is proven not sent. A `dispatching` row is an `executing` effect.
  const cases = EFFECT_DECISION_FIXTURES.filter(
    ({ stored, current, observed }) =>
      stored?.state === 'executing' &&
      stored.identity.policy === 'after-failure' &&
      current.policy === 'after-failure' &&
      (observed === 'started' || observed === 'not-started' || observed === 'unknown')
  )

  it.each(cases)(
    'a lost send the host reports as $observed is a $expected',
    async ({ stored, current, observed, expected }) => {
      expect(decideEffect({ stored, current, observed })).toBe(expected)
      addBot(botDefinition('bot-a'))
      addReminder('bot-a', 'r1', now)
      host.behavior.set('bot-a', observed === 'not-started' ? 'hang' : 'admit-then-hang')
      const crashed = makeRuntime({ turnTimeoutMs: 10 * 60_000 })
      void scheduler(crashed).tick()
      await until(() => host.origins.length === 1, 'the launch being dispatched')
      expect(states(crashed, 'bot-a')).toEqual(['dispatching'])
      if (observed === 'unknown') {
        host.receiptAnswer = () => ({ state: 'unknown' })
      }
      host.behavior.set('bot-a', 'ok')
      const restarted = makeRuntime()
      const pass = scheduler(restarted)
      for (let tick = 0; tick < 3; tick += 1) {
        now += LEASE_EXPIRED_MS
        await pass.tick()
      }
      expect(host.origins).toHaveLength(expected === 'execute' ? 2 : 1)
      // accepted rows leave the default list
      expect(restarted.deliveries.list('bot-a', ['accepted', 'unknown'])).toMatchObject([
        { state: expected === 'hold' ? 'unknown' : 'accepted' }
      ])
    }
  )
})

describe('event-driven producers', () => {
  const producers = [
    ['pull-request', 'pr:item-1:abc', { kind: 'pull-request', askedBy: 'pull-request' }],
    ['worker-ask', 'worker-ask:hold-1:2:1', { kind: 'avatar', askedBy: 'avatar' }],
    ['owner-answer', 'answer:ask-1', { kind: 'home', askedBy: 'owner' }],
    ['avatar', 'avatar:msg_1', { kind: 'avatar', askedBy: 'avatar' }],
    ['review', 'review:item-2:def', { kind: 'review', askedBy: 'review' }]
  ] as const

  it.each(producers)(
    'a %s wake is taken in before it is sent, and a replay finds the first one',
    async (source, occurrenceKey, kind) => {
      const runtime = makeRuntime()
      addBot(botDefinition('bot-a'))
      const trigger = { botId: 'bot-a', title: 'Event', text: 'Something happened', ...kind }
      const occurrence = { occurrenceKey, source, trigger }
      if (source === 'review') {
        // hosted reviews need an enrolled item, so only their durable intake is checked here
        runtime.setPaused('bot-a', true)
        expect(await deliverBotOccurrence(runtime, occurrence)).toBeNull()
        expect(runtime.deliveries.list('bot-a')).toEqual([])
        return
      }
      const chat = await deliverBotOccurrence(runtime, occurrence)
      expect(chat?.botId).toBe('bot-a')
      expect(await deliverBotOccurrence(runtime, occurrence)).toEqual(chat)
      const changed = { ...occurrence, trigger: { ...trigger, text: 'Something else' } }
      expect(await deliverBotOccurrence(runtime, changed)).toBeNull()
      expect(runtime.deliveries.list('bot-a', ['accepted'])).toHaveLength(1)
      expect(host.launched.size).toBe(1)
      expect(store.usage('bot-a').wakes).toBe(1)
    }
  )

  it.each(producers.filter(([source]) => source !== 'review'))(
    'a %s wake taken in by a process that died before sending goes out once after restart',
    async (source, occurrenceKey, kind) => {
      addBot(botDefinition('bot-a'))
      const trigger = { botId: 'bot-a', title: 'Event', text: 'Something happened', ...kind }
      const dead = makeRuntime()
      dead.setPaused('bot-a', true)
      expect(await deliverBotOccurrence(dead, { occurrenceKey, source, trigger })).toBeNull()
      const restarted = makeRuntime()
      restarted.setPaused('bot-a', false)
      await scheduler(restarted).tick()
      await scheduler(restarted).tick()
      expect(restarted.deliveries.byOccurrence('bot-a', occurrenceKey)?.state).toBe('accepted')
      expect(host.launched.size).toBe(1)
    }
  )
})

describe('sleep, pause and coalescing', () => {
  it('coalesces a schedule missed during a long sleep into one wake and shows the next one', async () => {
    const runtime = makeRuntime()
    const pass = scheduler(runtime)
    addBot(
      botDefinition('bot-a', {
        schedule: {
          rrule: 'FREQ=HOURLY;INTERVAL=1',
          timezone: 'UTC',
          summary: 'Hourly check',
          confirmedAt: now,
          nextRunAt: null
        }
      })
    )
    await pass.tick()
    runtime.setPaused('bot-a', true)
    now += 10 * 3_600_000
    await pass.tick()
    expect(runtime.deliveries.list('bot-a')).toEqual([])
    runtime.setPaused('bot-a', false)
    await pass.tick()
    expect(host.titles).toEqual(['bot-a · Hourly check'])
    const next = store.getBot('bot-a')?.schedule?.nextRunAt ?? 0
    expect(next).toBeGreaterThan(now)
    expect(next - now).toBeLessThanOrEqual(3_600_000)
    expect(pass.nextWake('bot-a')).toBe(next)
  })

  it('keeps a paused bot’s due work and receipts, and sends it once on resume', async () => {
    const runtime = makeRuntime()
    const pass = scheduler(runtime)
    addBot(botDefinition('bot-a'))
    addReminder('bot-a', 'r1', now)
    await pass.tick()
    const [delivered] = runtime.deliveries.list('bot-a', ['accepted'])
    runtime.setPaused('bot-a', true)
    await runtime.deliver({
      botId: 'bot-a',
      kind: 'home',
      title: 'Home',
      askedBy: 'owner',
      text: 'While paused'
    })
    await pass.tick()
    expect(states(runtime, 'bot-a')).toEqual(['ready'])
    expect(runtime.deliveries.get(delivered?.id ?? '')?.receipt).not.toBeNull()
    runtime.setPaused('bot-a', false)
    await pass.tick()
    expect(states(runtime, 'bot-a')).toEqual([])
    expect(host.titles).toEqual(['bot-a · Reminder r1', 'bot-a · Home'])
  })
})

describe('Mercury admission', () => {
  function mercuryPort(
    blocked: () => MercuryProfileBlock | null,
    engine = () => 'mercury' as const
  ) {
    const port: BotMercuryPort = {
      engine: () => engine(),
      blocked: () => blocked(),
      refused: (_botId, reason) => refusals.push(reason)
    }
    return port
  }

  it('starts a Home you open as your turn, which unattended work cannot borrow', async () => {
    let blocked: MercuryProfileBlock | null = 'runtime-unavailable'
    const runtime = makeRuntime({ mercury: mercuryPort(() => blocked) })
    addBot(botDefinition('bot-m'))
    expect(await runtime.startOwnerHome('bot-m')).toBeNull()
    blocked = null
    addReminder('bot-m', 'r1', now)
    await scheduler(runtime).tick()
    expect(host.origins).toEqual([])

    expect(await runtime.startOwnerHome('bot-m')).toMatchObject({ botId: 'bot-m', kind: 'home' })
    // a second open finds the live Home and starts nothing
    expect(await runtime.startOwnerHome('bot-m')).toBeNull()
    now += 20 * TICK_MS
    await scheduler(runtime).tick()
    expect(runtime.deliveries.list('bot-m')).toEqual([
      expect.objectContaining({ state: 'ready', reason: 'refused:unattended-unmetered' })
    ])
    expect(host.origins).toEqual([{ kind: 'owner' }])
  })

  it('holds unattended work for a Mercury bot without spending attempts or wakes, and says so once', async () => {
    const runtime = makeRuntime({ mercury: mercuryPort(() => null) })
    const pass = scheduler(runtime)
    addBot(botDefinition('bot-m'))
    addReminder('bot-m', 'r1', now)
    for (let tick = 0; tick < 3; tick += 1) {
      await pass.tick()
      now += 20 * TICK_MS
    }
    const [held] = runtime.deliveries.list('bot-m')
    expect(held).toMatchObject({
      state: 'ready',
      attempts: 0,
      reason: 'refused:unattended-unmetered'
    })
    expect(refusals).toEqual(['unattended-unmetered'])
    expect(host.launched.size).toBe(0)
    expect(store.usage('bot-m').wakes).toBe(0)
  })

  it('keeps pending work readable when Mercury is turned off, and delivers it once on Claude', async () => {
    let engine: 'mercury' | 'claude' = 'mercury'
    let blocked: MercuryProfileBlock | null = 'runtime-unavailable'
    const port: BotMercuryPort = {
      engine: () => engine,
      blocked: () => blocked,
      refused: (_botId, reason) => refusals.push(reason)
    }
    const runtime = makeRuntime({ mercury: port })
    const pass = scheduler(runtime)
    addBot(botDefinition('bot-m'))
    addReminder('bot-m', 'r1', now)
    await pass.tick()
    const [held] = runtime.deliveries.list('bot-m')
    expect(held && botDeliveryView(held)).toMatchObject({
      state: 'ready',
      attempts: 0,
      reason: 'refused:runtime-unavailable',
      title: 'Reminder r1'
    })
    engine = 'claude'
    blocked = null
    now += 16 * TICK_MS
    await pass.tick()
    expect(states(runtime, 'bot-m')).toEqual([])
    expect(host.launched.size).toBe(1)
    expect(store.usage('bot-m').wakes).toBe(1)
  })

  it('delivers unattended work once the profile may spend without you, recording the receipt', async () => {
    let ready = false
    const port: BotMercuryPort = {
      engine: () => 'mercury',
      blocked: () => null,
      unattendedReady: () => ready,
      refused: (_botId, reason) => refusals.push(reason)
    }
    host.receiptAnswer = (sessionId) =>
      host.launched.has(sessionId)
        ? {
            state: 'accepted',
            receipt: {
              kind: 'mercury',
              clientMessageId: null,
              admissionId: 'adm-1',
              executionGeneration: 1,
              authorityEpoch: 3
            }
          }
        : null
    const base = makeRuntime({ mercury: port })
    expect(base.admits({ ...timerTrigger('bot-m') }, false)).toEqual({
      ok: false,
      reason: 'unattended-unmetered'
    })
    ready = true
    const committed: string[] = []
    const runtime = new BotRuntime({
      ...deps({ mercury: port }),
      deliveryBudget: {
        reserve: () => ({ ok: true }),
        commit: (admission) => committed.push(admission.receipt.kind),
        release: () => {}
      }
    })
    addBot(botDefinition('bot-m'))
    addReminder('bot-m', 'r1', now)
    await scheduler(runtime).tick()
    const [accepted] = runtime.deliveries.list('bot-m', ['accepted'])
    expect(accepted?.receipt).toMatchObject({ kind: 'mercury', admissionId: 'adm-1' })
    expect(Object.isFrozen(runtime.deliveries.admissionContext(accepted?.id ?? ''))).toBe(true)
    expect(committed).toEqual(['mercury'])
    expect(store.usage('bot-m').wakes).toBe(1)
    expect(refusals).toEqual([])
  })

  describe('a chat whose last turn Mercury lost', () => {
    const channel = {
      kind: 'slack',
      bindingId: 'eng-binding',
      threadId: 'thread1',
      outsider: null
    } as const
    const home = { botId: 'bot-m', kind: 'home', askedBy: 'owner', title: 'Event' } as const
    const slack = { ...home, kind: 'slack', channel } as const

    function meteredRuntime() {
      return new BotRuntime({
        ...deps({
          mercury: {
            engine: () => 'mercury',
            blocked: () => null,
            unattendedReady: () => true,
            refused: (_botId, reason) => refusals.push(reason)
          }
        }),
        deliveryBudget: { reserve: () => ({ ok: true }), commit: () => {}, release: () => {} }
      })
    }

    async function lostChat(runtime: BotRuntime, trigger: typeof home | typeof slack) {
      addBot(botDefinition('bot-m'))
      host.receiptAnswer = () => ({
        state: 'accepted',
        receipt: { kind: 'host', clientMessageId: null }
      })
      const chat = await deliverBotOccurrence(runtime, {
        occurrenceKey: 'first',
        source: 'deferred',
        trigger: { ...trigger, text: 'Start' }
      })
      if (!chat?.sessionId) {
        throw new Error('expected a live chat')
      }
      host.lostTurns.add(chat.sessionId)
      return { chatId: chat.id, sessionId: chat.sessionId }
    }

    it.each([
      ['Home', home],
      ['Slack thread', slack]
    ] as const)(
      'keeps the %s chat and holds its wakes until your message there settles the turn',
      async (_name, trigger) => {
        const runtime = meteredRuntime()
        const { chatId, sessionId } = await lostChat(runtime, trigger)
        const occurrence = {
          occurrenceKey: 'second',
          source: 'deferred',
          trigger: { ...trigger, text: 'Carry on' }
        } as const
        expect(await deliverBotOccurrence(runtime, occurrence)).toBeNull()
        expect(store.chatBySession(sessionId)?.id).toBe(chatId)
        expect(host.launched.size).toBe(1)
        expect(runtime.deliveries.list('bot-m')).toMatchObject([
          { state: 'retry', attempts: 0, reason: 'refused:unresolved-turn' }
        ])
        expect(store.usage('bot-m').wakes).toBe(1)

        host.lostTurns.delete(sessionId)
        now += 16 * TICK_MS
        expect(await runtime.flushSome('bot-m', 1)).toBe(1)
        expect(runtime.deliveries.byOccurrence('bot-m', 'second')).toMatchObject({
          state: 'accepted',
          sessionId
        })
        expect(host.launched.size).toBe(1)
      }
    )

    it('keeps the chat when the turn is lost while a wake goes out', async () => {
      const runtime = meteredRuntime()
      const { chatId, sessionId } = await lostChat(runtime, home)
      host.lostTurnsSeenAfterSend = true
      await deliverBotOccurrence(runtime, {
        occurrenceKey: 'second',
        source: 'deferred',
        trigger: { ...home, text: 'Carry on' }
      })
      expect(runtime.homeChat('bot-m')).toMatchObject({ id: chatId, sessionId })
      expect(runtime.deliveries.list('bot-m')).toMatchObject([
        { state: 'retry', attempts: 0, sessionId: null, reason: 'refused:unresolved-turn' }
      ])
    })

    it('keeps a wake sent outside the drain, instead of losing it', async () => {
      const runtime = meteredRuntime()
      const { sessionId } = await lostChat(runtime, home)
      expect(await runtime.deliver({ ...home, text: 'Resume' })).toBeNull()
      expect(runtime.homeChat('bot-m')?.sessionId).toBe(sessionId)
      expect(states(runtime, 'bot-m')).toEqual(['ready'])
    })

    it('is retired neither for idleness nor by an outsider joining the thread', async () => {
      const runtime = meteredRuntime()
      const { sessionId } = await lostChat(runtime, slack)
      now += BOT_CHAT_IDLE_MS + TICK_MS
      await runtime.expireIdleChats()
      expect(store.chatBySession(sessionId)).not.toBeNull()
      await deliverBotOccurrence(runtime, {
        occurrenceKey: 'outsider',
        source: 'channel',
        trigger: {
          ...slack,
          askedBy: 'outsider',
          channel: { ...channel, outsider: { sender: 'U_DEV', text: 'Hi' } },
          text: 'Hi'
        }
      })
      expect(store.chatBySession(sessionId)).not.toBeNull()
      expect(host.launched.size).toBe(1)
    })
  })

  it('fails closed on unattended metered work when no budget can hold it', async () => {
    class AdmittingRuntime extends BotRuntime {
      override admits() {
        return { ok: true } as const
      }
    }
    const runtime = new AdmittingRuntime(
      deps({
        mercury: { engine: () => 'mercury', blocked: () => null, refused: () => {} }
      })
    )
    addBot(botDefinition('bot-m'))
    addReminder('bot-m', 'r1', now)
    await scheduler(runtime).tick()
    expect(runtime.deliveries.list('bot-m')).toMatchObject([
      { state: 'retry', attempts: 0, reason: 'refused:unmetered' }
    ])
    expect(host.launched.size).toBe(0)
  })

  it('waits on a spending gate without spending an attempt, and commits it with the receipt', async () => {
    const committed: string[] = []
    let open = false
    const runtime = new BotRuntime({
      ...deps(),
      deliveryBudget: {
        reserve: () => (open ? { ok: true } : { ok: false, reason: 'budget-exhausted' }),
        commit: (admission) => committed.push(`${admission.deliveryId}:${admission.receipt.kind}`),
        release: () => {}
      }
    })
    const pass = scheduler(runtime)
    addBot(botDefinition('bot-a'))
    addReminder('bot-a', 'r1', now)
    await pass.tick()
    const [held] = runtime.deliveries.list('bot-a')
    expect(held).toMatchObject({ state: 'retry', attempts: 0, reason: 'refused:budget-exhausted' })
    expect(host.launched.size).toBe(0)
    open = true
    now += 16 * TICK_MS
    await pass.tick()
    expect(committed).toEqual([`${held?.id}:host`])
    expect(store.usage('bot-a').wakes).toBe(1)
  })
})

function timerTrigger(botId: string) {
  return { botId, kind: 'timer', askedBy: 'timer', title: 'Timer', text: 'Wake' } as const
}

function never(): never {
  throw new Error('expected a delivery row')
}
