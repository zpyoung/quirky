import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { newProcessSpendHolder, vanishedSpendHolders } from './mercury-spend-holder-process'
import {
  MERCURY_SPEND_HOLDER_STALE_MS,
  MercurySpendLedger,
  mercurySpendWindow,
  type MercuryAttempt,
  type MercuryGrantRequest
} from './mercury-spend-ledger'
import {
  MERCURY_PRICE_BOOK,
  mercuryCallBoundMicros,
  type MercuryPriceBook
} from './mercury-spend-prices'
import {
  MERCURY_SPEND_SCHEMA_V1,
  MERCURY_SPEND_SCHEMA_V2,
  MERCURY_SPEND_SCHEMA_V3,
  hashGrant
} from './mercury-spend-schema'

const SHAPE = { requestBytes: 1_000, maxOutputTokens: 1_000, imageBlocks: 0 }
const SONNET_BOUND = mercuryCallBoundMicros(MERCURY_PRICE_BOOK.models['claude-sonnet-5-5'], SHAPE)
const USAGE = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }

const opened: MercurySpendLedger[] = []
afterEach(() => {
  for (const ledger of opened.splice(0)) {
    ledger.release()
  }
})

function ledgerAt(
  clock: { now: number },
  options: {
    directory?: string
    holder?: string
    priceBook?: MercuryPriceBook
    priceBooks?: MercuryPriceBook[]
  } = {}
): MercurySpendLedger {
  const ledger = new MercurySpendLedger({
    directory: options.directory ?? ':memory:',
    now: () => clock.now,
    ...(options.holder ? { holder: options.holder } : {}),
    ...(options.priceBook ? { priceBook: options.priceBook } : {}),
    ...(options.priceBooks ? { priceBooks: options.priceBooks } : {})
  })
  ledger.heartbeat()
  opened.push(ledger)
  return ledger
}

function mint(ledger: MercurySpendLedger, change: Partial<MercuryGrantRequest> = {}): string {
  const minted = ledger.mintGrant({
    profileKey: 'profile-a',
    launchId: 'launch-1',
    actor: 'avatar',
    role: 'avatar',
    trigger: 'owner',
    sessionId: 'sess_01',
    submissionId: randomUUID(),
    assignmentId: null,
    parentGrantHash: null,
    capMicros: null,
    model: 'claude-sonnet-5-5',
    ...change
  })
  if ('refused' in minted) {
    throw new Error(minted.refused)
  }
  return minted.token
}

function attempt(token: string, change: Partial<MercuryAttempt> = {}): MercuryAttempt {
  return {
    profileKey: 'profile-a',
    launchId: 'launch-1',
    grantToken: token,
    sessionId: 'sess_01',
    admissionId: 'adm_01',
    callId: randomUUID(),
    attemptId: randomUUID(),
    callKind: 'turn',
    parentCallId: null,
    model: 'claude-sonnet-5-5',
    shape: SHAPE,
    ...change
  }
}

describe('MercurySpendLedger', () => {
  it('starts a new allowance at each local day, week and month', () => {
    const clock = { now: new Date(2026, 11, 31, 23, 0).getTime() }
    const ledger = ledgerAt(clock)
    const token = mint(ledger)
    ledger.setLimit({ scope: 'profile', profileKey: 'profile-a' }, 'day', SONNET_BOUND, null)
    ledger.setLimit({ scope: 'profile', profileKey: 'profile-a' }, 'month', SONNET_BOUND * 3, null)

    expect(ledger.reserve(attempt(token)).ok).toBe(true)
    expect(ledger.reserve(attempt(token))).toEqual({ ok: false, reason: 'limit-reached' })

    clock.now = new Date(2027, 0, 1, 0, 1).getTime()
    expect(ledger.reserve(attempt(token)).ok).toBe(true)
    const [day, , month] = ledger.totals('profile-a')
    expect([day.projectedMicros, month.projectedMicros]).toEqual([SONNET_BOUND, SONNET_BOUND])
    expect(mercurySpendWindow('week', clock.now).start).toBe(new Date(2026, 11, 28).getTime())
  })

  it('keeps settled estimates at the prices they were made under when prices change', () => {
    const clock = { now: 1_000 }
    const directory = mkdtempSync(join(tmpdir(), 'mercury-spend-'))
    const older: MercuryPriceBook = { ...MERCURY_PRICE_BOOK, version: 'list-older' }
    const doubled: MercuryPriceBook = {
      ...MERCURY_PRICE_BOOK,
      version: 'list-newer',
      models: {
        ...MERCURY_PRICE_BOOK.models,
        'claude-sonnet-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 8 }
      }
    }
    const before = ledgerAt(clock, { directory, priceBook: older })
    const first = before.reserve(attempt(mint(before)))
    if (first.ok) {
      before.settle(first.attemptId, USAGE)
    }
    before.release()
    opened.splice(opened.indexOf(before), 1)

    const after = ledgerAt(clock, { directory, priceBook: doubled, priceBooks: [older] })
    const next = after.reserve(attempt(mint(after)))
    expect(next).toEqual({
      ok: true,
      attemptId: expect.any(String),
      reservedMicros: 2 * SONNET_BOUND
    })
    if (next.ok) {
      after.settle(next.attemptId, USAGE)
    }
    expect(after.totals('profile-a')[0].settledMicros).toBe(300 + 600)
    expect(after.priceVersion).toBe('list-newer')
    expect(after.mintGrant({ ...grantRequest(), model: 'claude-unlisted' })).toEqual({
      refused: 'price-unavailable'
    })
  })

  it('never lets two processes on one record both spend its last allowance', () => {
    const clock = { now: 1_000 }
    const directory = mkdtempSync(join(tmpdir(), 'mercury-spend-'))
    const one = ledgerAt(clock, { directory })
    const two = ledgerAt(clock, { directory })
    one.setLimit({ scope: 'shared' }, 'day', SONNET_BOUND, null)
    const first = mint(one, { profileKey: 'profile-a' })
    const second = mint(two, { profileKey: 'profile-b', launchId: 'launch-2' })

    const results = [
      one.reserve(attempt(first)),
      two.reserve(attempt(second, { profileKey: 'profile-b', launchId: 'launch-2' }))
    ]

    expect(results.map((result) => result.ok)).toEqual([true, false])
    expect(results[1]).toEqual({ ok: false, reason: 'limit-reached' })
  })

  it('takes a limit change only against the limit you reviewed', () => {
    const ledger = ledgerAt({ now: 1_000 })
    const shared = { scope: 'shared' } as const

    expect(ledger.setLimit(shared, 'day', 5_000_000, null)).toBe(true)
    expect(ledger.setLimit(shared, 'day', 50_000_000, null)).toBe(false)
    expect(ledger.setLimit(shared, 'day', 10_000_000, 5_000_000)).toBe(true)
    expect(ledger.limit(shared, 'day')).toBe(10_000_000)
    expect(ledger.setControls('profile-a', 1, { unattended: true })).toBeNull()
  })

  it('refuses unattended work without a limit, a paused profile, and a second grant per send', () => {
    const ledger = ledgerAt({ now: 1_000 })
    const request = { trigger: 'unattended' as const, submissionId: 'sub_1' }

    expect(ledger.mintGrant({ ...grantRequest(), ...request })).toEqual({ refused: 'no-limit' })
    ledger.setLimit({ scope: 'profile', profileKey: 'profile-a' }, 'week', 1_000_000, null)
    const lost = mint(ledger, request)
    // a resend that never reached the owner is granted again, and the first grant is gone
    const token = mint(ledger, request)
    expect(ledger.reserve(attempt(lost))).toEqual({ ok: false, reason: 'grant-unknown' })
    expect(ledger.reserve(attempt(token)).ok).toBe(true)
    // once a call spent under it, the send's one allowance stands
    expect(ledger.mintGrant({ ...grantRequest(), ...request })).toEqual({
      refused: 'attribution-mismatch'
    })
    // removing the last limit stops unattended calls already granted
    ledger.setLimit({ scope: 'profile', profileKey: 'profile-a' }, 'week', null, 1_000_000)
    expect(ledger.reserve(attempt(token))).toEqual({ ok: false, reason: 'no-limit' })

    const owner = mint(ledger)
    ledger.setControls('profile-a', ledger.controls('profile-a').revision, { paused: true })
    expect(ledger.reserve(attempt(owner))).toEqual({ ok: false, reason: 'paused' })
    expect(ledger.mintGrant(grantRequest())).toEqual({ refused: 'paused' })
  })

  it('binds a grant to the first admission it serves and closes it on a second', () => {
    const ledger = ledgerAt({ now: 1_000 })
    const token = mint(ledger)

    expect(ledger.reserve(attempt(token)).ok).toBe(true)
    expect(ledger.reserve(attempt(token, { admissionId: 'adm_02' }))).toEqual({
      ok: false,
      reason: 'attribution-mismatch'
    })
    expect(ledger.reserve(attempt(token, { model: 'claude-opus-5-5' }))).toEqual({
      ok: false,
      reason: 'attribution-mismatch'
    })
  })

  it('meters your turn and Quirky’s work side by side on one profile, within the same limits', () => {
    const ledger = ledgerAt({ now: 1_000 })
    ledger.setLimit({ scope: 'profile', profileKey: 'profile-a' }, 'day', 3 * SONNET_BOUND, null)
    const yours = mint(ledger, { submissionId: 'sub_owner' })
    const automated = mint(ledger, {
      trigger: 'unattended',
      actor: 'bot:one',
      role: 'bot',
      sessionId: 'sess_02',
      submissionId: 'sub_auto',
      capMicros: SONNET_BOUND
    })
    const auto = (change: Partial<MercuryAttempt> = {}) =>
      attempt(automated, { sessionId: 'sess_02', admissionId: 'adm_02', ...change })

    const owner = ledger.reserve(attempt(yours))
    const first = ledger.reserve(auto())
    expect([owner.ok, first.ok]).toEqual([true, true])
    // the automated send's own budget is spent while the profile still has room
    expect(ledger.reserve(auto())).toEqual({ ok: false, reason: 'parent-limit-reached' })
    // a replayed request is never charged or sent twice
    if (first.ok) {
      expect(ledger.reserve(auto({ attemptId: first.attemptId }))).toEqual({
        ok: false,
        reason: 'attempt-reused'
      })
      // an answer with no usage keeps its whole bound as uncertain instead of guessing
      ledger.settle(first.attemptId, null)
    }
    if (owner.ok) {
      ledger.settle(owner.attemptId, USAGE)
    }
    const [day] = ledger.totals('profile-a')
    expect([day.uncertainCalls, day.uncertainMicros, day.settledMicros]).toEqual([
      1,
      SONNET_BOUND,
      300
    ])
    // your next call takes what is left; the uncertain call still counts against the limit
    expect(ledger.reserve(attempt(yours)).ok).toBe(true)
    expect(ledger.reserve(attempt(yours))).toEqual({ ok: false, reason: 'limit-reached' })
  })

  it('counts a departed holder’s reservations as uncertain when it leaves', () => {
    const clock = { now: 1_000 }
    const directory = mkdtempSync(join(tmpdir(), 'mercury-spend-'))
    const leaving = ledgerAt(clock, { directory })
    expect(leaving.reserve(attempt(mint(leaving))).ok).toBe(true)
    leaving.release()
    opened.splice(opened.indexOf(leaving), 1)

    const [day] = ledgerAt(clock, { directory }).totals('profile-a')
    expect([day.uncertainCalls, day.uncertainMicros, day.projectedMicros]).toEqual([
      1,
      SONNET_BOUND,
      SONNET_BOUND
    ])
  })

  it('after a sleep keeps the grants of a process that still runs and closes those of one that is gone', async () => {
    const clock = { now: 1_000 }
    const directory = mkdtempSync(join(tmpdir(), 'mercury-spend-'))
    const holderOf = (pid: number) => `${randomUUID()}@${pid}.${Date.now()}`
    const first = ledgerAt(clock, { directory })
    const running = ledgerAt(clock, { directory, holder: holderOf(process.ppid) })
    const { pid } = spawnSync(process.execPath, ['--version'])
    const gone = ledgerAt(clock, { directory, holder: holderOf(pid) })
    const kept = mint(running, { launchId: 'launch-2' })
    expect(running.reserve(attempt(kept, { launchId: 'launch-2' })).ok).toBe(true)
    const lost = mint(gone, { launchId: 'launch-3' })
    expect(gone.reserve(attempt(lost, { launchId: 'launch-3' })).ok).toBe(true)

    const leftBehind = ledgerAt(clock, { directory, holder: newProcessSpendHolder() })
    const unreleased = mint(leftBehind, { launchId: 'launch-4' })
    expect(leftBehind.reserve(attempt(unreleased, { launchId: 'launch-4' })).ok).toBe(true)

    clock.now += MERCURY_SPEND_HOLDER_STALE_MS + 1
    first.heartbeat(await vanishedSpendHolders(first.lateProcessHolders()))
    running.heartbeat()
    expect(first.unresolved('profile-a')).toMatchObject({ inFlightCalls: 1, uncertainCalls: 2 })
    expect(leftBehind.reserve(attempt(unreleased, { launchId: 'launch-4' })).ok).toBe(false)
    expect(running.reserve(attempt(kept, { launchId: 'launch-2' })).ok).toBe(true)
    expect(gone.reserve(attempt(lost, { launchId: 'launch-3' })).ok).toBe(false)
  })

  it('counts each call still holding spend once, from the record alone, across a vanished process', () => {
    const clock = { now: 1_000 }
    const directory = mkdtempSync(join(tmpdir(), 'mercury-spend-'))
    const staying = ledgerAt(clock, { directory })
    const vanishing = ledgerAt(clock, { directory })
    const token = mint(staying)
    expect(staying.reserve(attempt(token)).ok).toBe(true)
    const unknown = staying.reserve(attempt(token))
    const billed = staying.reserve(attempt(token))
    if (!unknown.ok || !billed.ok) {
      throw new Error('a reservation was refused')
    }
    // no usage came back, so no tokens are known and the whole bound stays held
    staying.settle(unknown.attemptId, null)
    staying.settle(billed.attemptId, USAGE)
    const theirs = mint(vanishing, { launchId: 'launch-2' })
    expect(vanishing.reserve(attempt(theirs, { launchId: 'launch-2' })).ok).toBe(true)
    expect(staying.unresolved('profile-a')).toEqual({
      inFlightCalls: 2,
      uncertainCalls: 1,
      heldMicros: SONNET_BOUND * 3
    })

    // neither process has beaten since: a reader can't tell either is alive, and counts both
    clock.now += MERCURY_SPEND_HOLDER_STALE_MS + 1
    expect(staying.unresolved('profile-a')).toEqual({
      inFlightCalls: 0,
      uncertainCalls: 3,
      heldMicros: SONNET_BOUND * 3
    })
    // the one that stayed beats again and turns the other's reservation uncertain, counted once
    staying.heartbeat()
    expect(staying.unresolved('profile-a')).toEqual({
      inFlightCalls: 1,
      uncertainCalls: 2,
      heldMicros: SONNET_BOUND * 3
    })
    expect(staying.unresolved('profile-b').uncertainCalls).toBe(0)
  })

  it('says when a used-up limit, its own or the shared one, has room again', () => {
    const clock = { now: new Date(2026, 11, 14, 9, 0).getTime() }
    const ledger = ledgerAt(clock)
    const token = mint(ledger)
    expect(ledger.exhaustedUntil('profile-a')).toBeNull()
    ledger.setLimit({ scope: 'shared' }, 'month', SONNET_BOUND, null)
    ledger.setLimit({ scope: 'profile', profileKey: 'profile-a' }, 'day', SONNET_BOUND * 2, null)
    expect(ledger.reserve(attempt(token)).ok).toBe(true)

    // the shared month is used up though the day isn't, so nothing on any profile fits this month
    const monthEnd = mercurySpendWindow('month', clock.now).end
    expect(ledger.exhaustedUntil('profile-a')).toBe(monthEnd)
    expect(ledger.exhaustedUntil('profile-b')).toBe(monthEnd)
  })

  it('skips dollar limits and bounds for flat grants while preserving pause and attribution', () => {
    const ledger = ledgerAt({ now: 1_000 })
    ledger.setLimit({ scope: 'shared' }, 'day', 0, null)
    ledger.setLimit({ scope: 'profile', profileKey: 'profile-a' }, 'day', 0, null)
    ledger.setControls('profile-a', 0, { turnLimitMicros: 1 })

    const token = mint(ledger, {
      provider: 'openai-codex',
      model: 'gpt-5-codex',
      trigger: 'unattended',
      capMicros: 1,
      billing: { kind: 'flat' }
    })
    const reserved = ledger.reserve(attempt(token, { model: 'gpt-5-codex', shape: null }))
    expect(reserved).toEqual({ ok: true, attemptId: expect.any(String), reservedMicros: 0 })
    if (reserved.ok) {
      ledger.settle(reserved.attemptId, USAGE)
    }
    const [day] = ledger.totals('profile-a')
    expect([day.settledMicros, day.projectedMicros, day.uncertainCalls]).toEqual([0, 0, 0])
    expect(day.unknownCost).toBeUndefined()

    // flat still enforces attribution and pause
    expect(ledger.reserve(attempt(token, { model: 'other-model' }))).toEqual({
      ok: false,
      reason: 'attribution-mismatch'
    })
    ledger.setControls('profile-a', ledger.controls('profile-a').revision, { paused: true })
    expect(ledger.reserve(attempt(token, { model: 'gpt-5-codex' }))).toEqual({
      ok: false,
      reason: 'paused'
    })
  })

  it('enforces unknown token rates only when a limit applies and catches changed limits between grant and call', () => {
    const ledger = ledgerAt({ now: 1_000 })

    // non-Anthropic provider naming a Claude model without rates must not borrow Anthropic list prices
    const noLimitGrant = mint(ledger, {
      provider: 'openrouter',
      model: 'claude-sonnet-5-5',
      billing: { kind: 'token' }
    })
    const unknownInFlight = ledger.reserve(attempt(noLimitGrant, { model: 'claude-sonnet-5-5' }))
    expect(unknownInFlight).toEqual({ ok: true, attemptId: expect.any(String), reservedMicros: 0 })
    expect(ledger.unresolved('profile-a')).toEqual({
      inFlightCalls: 1,
      uncertainCalls: 0,
      heldMicros: 0,
      unknownCost: true
    })
    if (unknownInFlight.ok) {
      ledger.settle(unknownInFlight.attemptId, USAGE)
    }
    expect(ledger.totals('profile-a')[0]).toMatchObject({
      settledMicros: 0,
      projectedMicros: 0,
      unknownCost: true,
      unknownCalls: 1
    })
    expect(ledger.totals(null)[0]).toMatchObject({
      unknownCost: true,
      unknownCalls: 1
    })

    // adding a per-turn limit between grant and call blocks the next attempt under that grant
    const controlsRev = ledger.controls('profile-a').revision
    ledger.setControls('profile-a', controlsRev, { turnLimitMicros: 500_000 })
    expect(ledger.reserve(attempt(noLimitGrant, { model: 'claude-sonnet-5-5' }))).toEqual({
      ok: false,
      reason: 'price-unavailable'
    })
    expect(
      ledger.mintGrant({
        ...grantRequest(),
        provider: 'openrouter',
        model: 'claude-sonnet-5-5',
        billing: { kind: 'token' }
      })
    ).toEqual({ refused: 'price-unavailable' })

    // parent grant cap also requires rates on a child grant
    ledger.setControls('profile-a', controlsRev + 1, { turnLimitMicros: null })
    const parent = mint(ledger, {
      provider: 'openai',
      model: 'gpt-5',
      capMicros: 500_000,
      billing: { kind: 'token', rates: { input: 2, output: 10, cacheRead: 0.5, cacheWrite: 2 } }
    })
    const parentRow = ledger.reserve(attempt(parent, { model: 'gpt-5' }))
    expect(parentRow.ok).toBe(true)
    expect(
      ledger.mintGrant({
        ...grantRequest(),
        provider: 'openai',
        model: 'gpt-unknown-child',
        parentGrantHash: hashGrant(parent),
        billing: { kind: 'token' }
      })
    ).toEqual({ refused: 'price-unavailable' })
  })

  it('keeps custom grant rates across rate updates and enforces turn limits added after a priced grant', () => {
    const ledger = ledgerAt({ now: 1_000 })
    const customRates = { input: 3, output: 15, cacheRead: 0.5, cacheWrite: 6 }
    const firstBound = mercuryCallBoundMicros(customRates, SHAPE)
    const firstToken = mint(ledger, {
      provider: 'openai',
      model: 'gpt-5',
      billing: { kind: 'token', rates: customRates }
    })

    // later grant uses different rates; earlier grant settles at its original persisted rates
    mint(ledger, {
      provider: 'openai',
      model: 'gpt-5',
      billing: {
        kind: 'token',
        rates: { input: 30, output: 150, cacheRead: 5, cacheWrite: 60 }
      }
    })
    const first = ledger.reserve(attempt(firstToken, { model: 'gpt-5' }))
    expect(first).toEqual({ ok: true, attemptId: expect.any(String), reservedMicros: firstBound })
    if (first.ok) {
      ledger.settle(first.attemptId, USAGE)
    }
    expect(ledger.totals('profile-a')[0].settledMicros).toBe(100 * 3 + 10 * 15)

    // adding a per-turn cap smaller than the call bound after grant minting stops the next attempt
    ledger.setControls('profile-a', ledger.controls('profile-a').revision, {
      turnLimitMicros: firstBound - 1
    })
    expect(ledger.reserve(attempt(firstToken, { model: 'gpt-5' }))).toEqual({
      ok: false,
      reason: 'parent-limit-reached'
    })
  })

  it('migrates v3 spend databases to v4 while keeping old limits, controls, grants and attempts intact', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mercury-spend-v3-'))
    mkdirSync(join(directory, 'spend'), { recursive: true })
    const db = new SyncDatabase(join(directory, 'spend', 'spend.db'))
    db.exec('BEGIN IMMEDIATE')
    db.exec(MERCURY_SPEND_SCHEMA_V1)
    db.exec(MERCURY_SPEND_SCHEMA_V2)
    db.exec(MERCURY_SPEND_SCHEMA_V3)
    const oldToken = 'a'.repeat(43)
    const oldHash = hashGrant(oldToken)
    db.exec("INSERT INTO spend_holders (holder, heartbeat_ms) VALUES ('old-holder', 500)")
    db.prepare(
      'INSERT INTO spend_limits (scope, profile_key, period, currency, provider, amount_micros, updated_ms) ' +
        "VALUES ('profile', 'profile-a', 'day', 'USD', 'anthropic', ?, 500)"
    ).run(SONNET_BOUND * 2)
    db.prepare(
      'INSERT INTO spend_controls (profile_key, paused, unattended, turn_limit_micros, hard_required, revision, updated_ms) ' +
        "VALUES ('profile-a', 0, 1, NULL, 1, 3, 500)"
    ).run()
    db.prepare(
      'INSERT INTO spend_grants (grant_hash, profile_key, launch_id, holder, actor, role, trigger, ' +
        'session_id, submission_id, admission_id, assignment_id, parent_grant_hash, cap_micros, model, ' +
        "price_version, state, created_ms) VALUES (?, 'profile-a', 'launch-1', 'old-holder', 'avatar', " +
        "'avatar', 'owner', 'sess_01', 'sub_v3', 'adm_01', NULL, NULL, NULL, 'claude-sonnet-5-5', ?, 'open', 500)"
    ).run(oldHash, MERCURY_PRICE_BOOK.version)
    db.prepare(
      'INSERT INTO spend_attempts (attempt_id, call_id, call_kind, parent_call_id, grant_hash, profile_key, ' +
        'launch_id, holder, model, price_version, currency, provider, reserved_micros, state, settled_micros, ' +
        "created_ms, settled_ms) VALUES ('att_v3', 'call_v3', 'turn', NULL, ?, 'profile-a', 'launch-1', " +
        "'old-holder', 'claude-sonnet-5-5', ?, 'USD', 'anthropic', ?, 'settled', 450, 500, 600)"
    ).run(oldHash, MERCURY_PRICE_BOOK.version, SONNET_BOUND)
    db.pragma('user_version = 3')
    db.exec('COMMIT')
    db.close()

    const ledger = ledgerAt({ now: 1_000 }, { directory })
    expect(ledger.limit({ scope: 'profile', profileKey: 'profile-a' }, 'day')).toBe(
      SONNET_BOUND * 2
    )
    expect(ledger.controls('profile-a')).toEqual({
      paused: false,
      unattended: true,
      turnLimitMicros: null,
      hardRequired: true,
      revision: 3
    })
    expect(ledger.totals('profile-a')[0]).toMatchObject({
      settledMicros: 450,
      projectedMicros: 450,
      limitMicros: SONNET_BOUND * 2
    })
    // old open v3 grant still reserves and settles under its original Anthropic price book
    const next = ledger.reserve(attempt(oldToken))
    expect(next).toEqual({ ok: true, attemptId: expect.any(String), reservedMicros: SONNET_BOUND })
    // remaining budget is (2 * SONNET_BOUND - 450), so another SONNET_BOUND call is refused
    expect(ledger.reserve(attempt(oldToken))).toEqual({ ok: false, reason: 'limit-reached' })
  })
})

function grantRequest(): MercuryGrantRequest {
  return {
    profileKey: 'profile-a',
    launchId: 'launch-1',
    actor: 'bot:one',
    role: 'bot',
    trigger: 'owner',
    sessionId: 'sess_01',
    submissionId: randomUUID(),
    assignmentId: null,
    parentGrantHash: null,
    capMicros: null,
    model: 'claude-sonnet-5-5'
  }
}
