import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { MercuryConnection } from '../../shared/mercury-connections'
import type { MercuryProfileSlot } from './mercury-profile-registry'
import { MercuryProfileSpending } from './mercury-profile-spending'
import { MercurySpendLedger, type MercuryAttempt } from './mercury-spend-ledger'
import { MERCURY_PRICE_BOOK, mercuryCallBoundMicros } from './mercury-spend-prices'

const SHAPE = { requestBytes: 1_000, maxOutputTokens: 1_000, imageBlocks: 0 }
const SONNET_BOUND = mercuryCallBoundMicros(MERCURY_PRICE_BOOK.models['claude-sonnet-5-5'], SHAPE)

const AVATAR: MercuryProfileSlot = { quirkyProfileId: 'quirky-1', role: 'avatar' }
const BOT: MercuryProfileSlot = { quirkyProfileId: 'quirky-1', role: 'bot', botId: 'bot-1' }

const opened: MercurySpendLedger[] = []
afterEach(() => {
  for (const ledger of opened.splice(0)) {
    ledger.release()
  }
})

function keyOf(slot: MercuryProfileSlot): string {
  return slot.role === 'bot'
    ? `${slot.quirkyProfileId}:bot:${slot.botId}`
    : `${slot.quirkyProfileId}:avatar`
}

function makeSpending(
  options: {
    directory?: string
    connections?: Map<string, MercuryConnection>
  } = {}
) {
  const ledger = new MercurySpendLedger({
    directory: options.directory ?? ':memory:',
    now: () => 1_000
  })
  if (!options.directory) {
    ledger.heartbeat()
    opened.push(ledger)
  }
  const launches = new Map<string, string | null>([
    [keyOf(AVATAR), 'launch-avatar'],
    [keyOf(BOT), 'launch-bot']
  ])
  let notifications = 0
  const spending = new MercuryProfileSpending({
    ledger,
    profileKey: keyOf,
    model: () => 'claude-sonnet-5-5',
    ...(options.connections ? { connection: (slot) => options.connections?.get(keyOf(slot)) } : {}),
    launchId: (profileKey) => launches.get(profileKey) ?? null,
    notify: () => {
      notifications += 1
    }
  })
  return {
    ledger,
    spending,
    launches,
    notifications: () => notifications
  }
}

function attemptFor(
  slot: MercuryProfileSlot,
  launchId: string,
  token: string,
  model: string,
  change: Partial<MercuryAttempt> = {}
): MercuryAttempt {
  return {
    profileKey: keyOf(slot),
    launchId,
    grantToken: token,
    sessionId: 'sess_01',
    admissionId: 'adm_01',
    callId: randomUUID(),
    attemptId: randomUUID(),
    callKind: 'turn',
    parentCallId: null,
    model,
    shape: SHAPE,
    ...change
  }
}

describe('MercuryProfileSpending', () => {
  it('reports limitApplies across profile, shared and per-turn caps, and waives all limits for flat', () => {
    const connections = new Map<string, MercuryConnection>([
      [
        keyOf(AVATAR),
        {
          provider: 'openai',
          model: 'gpt-5',
          protocol: 'chat',
          billing: { kind: 'token' }
        }
      ]
    ])
    const { ledger, spending } = makeSpending({ connections })

    expect(spending.limitApplies(AVATAR)).toBe(false)

    // per-turn cap alone counts as an applicable limit
    spending.setControls(AVATAR, 0, { turnLimitMicros: 500_000 })
    expect(spending.limitApplies(AVATAR)).toBe(true)

    spending.setControls(AVATAR, 1, { turnLimitMicros: null })
    expect(spending.limitApplies(AVATAR)).toBe(false)

    // profile limit counts
    spending.setLimit(AVATAR, 'month', 1_000_000, null)
    expect(spending.limitApplies(AVATAR)).toBe(true)
    spending.setLimit(AVATAR, 'month', null, 1_000_000)
    expect(spending.limitApplies(AVATAR)).toBe(false)

    // shared limit counts
    spending.setLimit(null, 'week', 2_000_000, null)
    expect(spending.limitApplies(AVATAR)).toBe(true)

    // switching to flat waives every limit even when shared, profile and turn limits are set
    spending.setLimit(AVATAR, 'day', 0, null)
    spending.setControls(AVATAR, 2, { turnLimitMicros: 1 })
    connections.set(keyOf(AVATAR), {
      provider: 'openai-codex',
      model: 'gpt-5-codex',
      protocol: 'responses',
      billing: { kind: 'flat' }
    })
    expect(spending.limitApplies(AVATAR)).toBe(false)
    expect(spending.block(AVATAR)).toBeNull()
    expect(ledger.limit({ scope: 'shared' }, 'week')).toBe(2_000_000)
  })

  it('skips dollar checks and required limits for flat while preserving opt-in, pause and grants', () => {
    const connections = new Map<string, MercuryConnection>([
      [
        keyOf(AVATAR),
        {
          provider: 'custom',
          model: 'llama-3.3',
          protocol: 'chat',
          billing: { kind: 'flat' },
          endpoint: 'http://127.0.0.1:11434/v1'
        }
      ],
      [
        keyOf(BOT),
        {
          provider: 'anthropic',
          model: 'claude-sonnet-5-5',
          protocol: 'messages',
          billing: { kind: 'token' }
        }
      ]
    ])
    const { ledger, spending } = makeSpending({ connections })

    // another profile exhausts a shared limit; flat profile is unaffected and never blocked
    spending.setLimit(null, 'day', SONNET_BOUND, null)
    const botTurn = spending.turn(BOT, 'turn-bot', 'owner', null)
    const botAuth = botTurn.authorize({ sessionId: 'sess_b', submissionId: 'sub_b', hard: true })
    if ('refused' in botAuth || botAuth.token === null) {
      throw new Error('expected bot grant')
    }
    expect(
      ledger.reserve(
        attemptFor(BOT, 'launch-bot', botAuth.token, 'claude-sonnet-5-5', {
          sessionId: 'sess_b'
        })
      ).ok
    ).toBe(true)
    expect(spending.block(BOT)?.reason).toBe('spend-limit-reached')
    expect(spending.block(AVATAR)).toBeNull()

    // flat still requires hard mode + unattended opt-in + not paused, without needing any limit
    spending.setLimit(null, 'day', null, SONNET_BOUND)
    expect(spending.unattendedReady(AVATAR)).toBe(false)
    spending.noteOwnerMode(keyOf(AVATAR), true)
    expect(spending.unattendedReady(AVATAR)).toBe(false)
    spending.setControls(AVATAR, ledger.controls(keyOf(AVATAR)).revision, { unattended: true })
    expect(spending.unattendedReady(AVATAR)).toBe(true)

    // grants are still required on a live route even for flat
    const unmetered = spending.turn(AVATAR, 'turn-1', 'unattended', null)
    expect(
      unmetered.authorize({ sessionId: 'sess_01', submissionId: 'sub_unmetered', hard: false })
    ).toEqual({ refused: 'grant-missing' })

    // valid flat unattended turn runs and settles without a limit
    const flatTurn = spending.turn(AVATAR, 'turn-2', 'unattended', null)
    const auth = flatTurn.authorize({ sessionId: 'sess_01', submissionId: 'sub_1', hard: true })
    if ('refused' in auth || auth.token === null) {
      throw new Error('expected flat grant')
    }
    const reserved = ledger.reserve(attemptFor(AVATAR, 'launch-avatar', auth.token, 'llama-3.3'))
    expect(reserved).toEqual({ ok: true, attemptId: expect.any(String), reservedMicros: 0 })
    if (reserved.ok) {
      ledger.settle(reserved.attemptId, {
        inputTokens: 50,
        outputTokens: 20,
        cacheReadTokens: 0,
        cacheWriteTokens: 0
      })
    }

    // pause still refuses flat grants and reservations
    spending.setPaused(AVATAR, true)
    expect(spending.unattendedReady(AVATAR)).toBe(false)
    const pausedTurn = spending.turn(AVATAR, 'turn-3', 'owner', null)
    expect(
      pausedTurn.authorize({ sessionId: 'sess_01', submissionId: 'sub_paused', hard: true })
    ).toEqual({ refused: 'paused' })
    expect(ledger.reserve(attemptFor(AVATAR, 'launch-avatar', auth.token, 'llama-3.3'))).toEqual({
      ok: false,
      reason: 'paused'
    })

    const [profileSummary] = spending.summary([AVATAR]).profiles
    expect(profileSummary.billing).toEqual({ kind: 'flat' })
    expect(profileSummary.unknownCost).toBe(false)
  })

  it('allows unknown-rate token models without limits, refuses once a limit applies, and never labels unknown as free', () => {
    const connections = new Map<string, MercuryConnection>([
      [
        keyOf(AVATAR),
        {
          provider: 'openrouter',
          model: 'openai/gpt-5-preview',
          protocol: 'chat',
          billing: { kind: 'token' }
        }
      ]
    ])
    const { ledger, spending } = makeSpending({ connections })

    expect(spending.limitApplies(AVATAR)).toBe(false)
    expect(spending.block(AVATAR)).toBeNull()
    expect(spending.summary([AVATAR]).profiles[0]).toMatchObject({
      billing: { kind: 'token' },
      unknownCost: true,
      unattendedReady: false
    })

    // manual turn with no limits succeeds and marks period as unknownCost rather than zero/free
    const open = spending.turn(AVATAR, 'turn-1', 'owner', null)
    const first = open.authorize({ sessionId: 'sess_01', submissionId: 'sub_1', hard: true })
    if ('refused' in first || first.token === null) {
      throw new Error('expected unknown-cost grant when no limit applies')
    }
    const reserved = ledger.reserve(
      attemptFor(AVATAR, 'launch-avatar', first.token, 'openai/gpt-5-preview')
    )
    expect(reserved).toEqual({ ok: true, attemptId: expect.any(String), reservedMicros: 0 })
    if (reserved.ok) {
      ledger.settle(reserved.attemptId, {
        inputTokens: 120,
        outputTokens: 40,
        cacheReadTokens: 0,
        cacheWriteTokens: 0
      })
    }
    const summaryAfter = spending.summary([AVATAR]).profiles[0]
    expect(summaryAfter.periods[0].unknownCost).toBe(true)
    expect(summaryAfter.periods[0].unknownCalls).toBe(1)
    expect(summaryAfter.unknownCost).toBe(true)

    // adding a shared limit requires rates immediately for both new turns and in-flight grants
    spending.setLimit(null, 'day', 5_000_000, null)
    expect(spending.limitApplies(AVATAR)).toBe(true)
    expect(
      spending
        .turn(AVATAR, 'turn-2', 'owner', null)
        .authorize({ sessionId: 'sess_01', submissionId: 'sub_2', hard: true })
    ).toEqual({ refused: 'price-unavailable' })
    expect(
      ledger.reserve(attemptFor(AVATAR, 'launch-avatar', first.token, 'openai/gpt-5-preview'))
    ).toEqual({ ok: false, reason: 'price-unavailable' })

    // supplying rates enables the turn and enforces the limit
    const rates = { input: 5, output: 15, cacheRead: 1, cacheWrite: 5 }
    connections.set(keyOf(AVATAR), {
      provider: 'openrouter',
      model: 'openai/gpt-5-preview',
      protocol: 'chat',
      billing: { kind: 'token', rates }
    })
    const pricedTurn = spending.turn(AVATAR, 'turn-3', 'owner', null)
    const pricedAuth = pricedTurn.authorize({
      sessionId: 'sess_01',
      submissionId: 'sub_3',
      hard: true
    })
    if ('refused' in pricedAuth || pricedAuth.token === null) {
      throw new Error('expected priced grant after rates supplied')
    }
    const pricedReserve = ledger.reserve(
      attemptFor(AVATAR, 'launch-avatar', pricedAuth.token, 'openai/gpt-5-preview')
    )
    expect(pricedReserve.ok).toBe(true)
    // historical unknown call in today's window remains flagged unknownCost even after rates arrive
    expect(spending.summary([AVATAR]).profiles[0].unknownCost).toBe(true)
  })

  it('distinguishes priced zero from flat and unknown, and preserves priced unattended limit requirement', () => {
    const connections = new Map<string, MercuryConnection>([
      [
        keyOf(AVATAR),
        {
          provider: 'openrouter',
          model: 'free-model',
          protocol: 'chat',
          billing: {
            kind: 'token',
            rates: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
          }
        }
      ]
    ])
    const { ledger, spending } = makeSpending({ connections })
    spending.noteOwnerMode(keyOf(AVATAR), true)
    spending.setControls(AVATAR, ledger.controls(keyOf(AVATAR)).revision, { unattended: true })

    // token billing with zero rates still requires a limit for unattended work
    expect(spending.unattendedReady(AVATAR)).toBe(false)
    expect(spending.summary([AVATAR]).profiles[0]).toMatchObject({
      billing: {
        kind: 'token',
        rates: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      },
      unknownCost: false
    })

    // setting a $0 limit blocks priced zero via limit-reached (unlike flat)
    spending.setLimit(AVATAR, 'day', 0, null)
    expect(spending.unattendedReady(AVATAR)).toBe(true)
    expect(spending.limitApplies(AVATAR)).toBe(true)
    expect(spending.block(AVATAR)?.reason).toBe('spend-limit-reached')

    spending.setLimit(AVATAR, 'day', 100_000, 0)
    const auth = spending
      .turn(AVATAR, 'turn-1', 'unattended', null)
      .authorize({ sessionId: 'sess_01', submissionId: 'sub_1', hard: true })
    if ('refused' in auth || auth.token === null) {
      throw new Error('expected priced-zero grant')
    }
    const reserved = ledger.reserve(attemptFor(AVATAR, 'launch-avatar', auth.token, 'free-model'))
    expect(reserved).toEqual({ ok: true, attemptId: expect.any(String), reservedMicros: 0 })
    expect(spending.summary([AVATAR]).profiles[0].unknownCost).toBe(false)
  })

  it('blocks flat connections when the spending record cannot be read', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mercury-spend-broken-'))
    mkdirSync(join(directory, 'spend'), { recursive: true })
    writeFileSync(join(directory, 'spend', 'spend.db'), 'not a sqlite database')
    const connections = new Map<string, MercuryConnection>([
      [
        keyOf(AVATAR),
        {
          provider: 'openai-codex',
          model: 'gpt-5-codex',
          protocol: 'responses',
          billing: { kind: 'flat' }
        }
      ]
    ])
    try {
      const { spending } = makeSpending({ directory, connections })
      expect(spending.limitApplies(AVATAR)).toBe(false)
      expect(spending.block(AVATAR)).toEqual({ reason: 'spend-record-unavailable' })
      expect(spending.unattendedReady(AVATAR)).toBe(false)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('preserves legacy behavior when no connection resolver is supplied', () => {
    const { ledger, spending } = makeSpending()
    expect(spending.limitApplies(AVATAR)).toBe(false)
    spending.noteOwnerMode(keyOf(AVATAR), true)
    spending.setControls(AVATAR, ledger.controls(keyOf(AVATAR)).revision, { unattended: true })
    expect(spending.unattendedReady(AVATAR)).toBe(false)
    expect(spending.summary([AVATAR]).profiles[0].billing).toBeUndefined()
    expect(spending.summary([AVATAR]).profiles[0].unknownCost).toBeUndefined()
  })
})
