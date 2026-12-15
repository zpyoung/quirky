import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { LedgerSpendGate } from './mercury-spend-gate'
import { MercurySpendLedger, type MercuryAttempt } from './mercury-spend-ledger'

const call = (profileKey: string, grantToken: string | null): MercuryAttempt => {
  const id = randomUUID()
  return {
    profileKey,
    launchId: 'launch-1',
    grantToken,
    sessionId: grantToken ? 'sess_01' : null,
    admissionId: grantToken ? 'adm_01' : null,
    callId: id,
    attemptId: id,
    callKind: 'turn',
    parentCallId: null,
    model: 'claude-sonnet-5-5',
    shape: { requestBytes: 100, maxOutputTokens: 1024, imageBlocks: 0 }
  }
}

function gate(): { gate: LedgerSpendGate; ledger: MercurySpendLedger; grant: string } {
  const ledger = new MercurySpendLedger({ directory: ':memory:', now: () => 1_000 })
  ledger.heartbeat()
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
    model: 'claude-sonnet-5-5'
  })
  if ('refused' in minted) {
    throw new Error(minted.refused)
  }
  return { gate: new LedgerSpendGate(ledger), ledger, grant: minted.token }
}

describe('LedgerSpendGate', () => {
  it('refuses every call without a grant, so an owner that names no admission spends nothing', () => {
    const { gate: spend, ledger } = gate()

    expect(spend.reserve(call('profile-a', null))).toEqual({ ok: false, reason: 'grant-missing' })
    expect(ledger.totals('profile-a')[0]?.projectedMicros ?? 0).toBe(0)
    ledger.release()
  })

  it('settles each reservation once and keeps a call with unknown usage counted', () => {
    const { gate: spend, ledger, grant } = gate()
    const first = spend.reserve(call('profile-a', grant))
    const second = spend.reserve(call('profile-a', grant))
    if (!first.ok || !second.ok) {
      throw new Error('both calls should be reserved')
    }
    const reported = { inputTokens: 5, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 }
    spend.settle(first.attemptId, reported)
    spend.settle(first.attemptId, null)
    spend.settle(second.attemptId, null)
    spend.settle(second.attemptId, null)

    const [day] = ledger.totals('profile-a')
    expect(day.settledMicros).toBe(5 * 2 + 7 * 10)
    expect([day.uncertainCalls, day.uncertainMicros]).toEqual([1, second.reservedMicros])
    ledger.release()
  })

  it('reserves and settles flat and unknown-cost attempts without labeling unknown as free', () => {
    const ledger = new MercurySpendLedger({ directory: ':memory:', now: () => 1_000 })
    ledger.heartbeat()
    const spend = new LedgerSpendGate(ledger)
    const flatGrant = ledger.mintGrant({
      profileKey: 'profile-flat',
      launchId: 'launch-1',
      actor: 'avatar',
      role: 'avatar',
      trigger: 'owner',
      sessionId: 'sess_01',
      submissionId: randomUUID(),
      assignmentId: null,
      parentGrantHash: null,
      capMicros: null,
      model: 'gpt-5-codex',
      provider: 'openai-codex',
      billing: { kind: 'flat' }
    })
    const unknownGrant = ledger.mintGrant({
      profileKey: 'profile-unknown',
      launchId: 'launch-2',
      actor: 'avatar',
      role: 'avatar',
      trigger: 'owner',
      sessionId: 'sess_01',
      submissionId: randomUUID(),
      assignmentId: null,
      parentGrantHash: null,
      capMicros: null,
      model: 'gpt-custom',
      provider: 'openai',
      billing: { kind: 'token' }
    })
    if ('refused' in flatGrant || 'refused' in unknownGrant) {
      throw new Error('grants should be minted')
    }

    const flatRes = spend.reserve({
      ...call('profile-flat', flatGrant.token),
      model: 'gpt-5-codex',
      shape: null
    })
    expect(flatRes).toEqual({ ok: true, attemptId: expect.any(String), reservedMicros: 0 })
    if (flatRes.ok) {
      spend.settle(flatRes.attemptId, {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0
      })
    }
    expect(ledger.totals('profile-flat')[0].unknownCost).toBeUndefined()

    const unknownRes = spend.reserve({
      ...call('profile-unknown', unknownGrant.token),
      launchId: 'launch-2',
      model: 'gpt-custom'
    })
    expect(unknownRes).toEqual({ ok: true, attemptId: expect.any(String), reservedMicros: 0 })
    if (unknownRes.ok) {
      spend.settle(unknownRes.attemptId, {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0
      })
    }
    expect(ledger.totals('profile-unknown')[0]).toMatchObject({
      settledMicros: 0,
      unknownCost: true,
      unknownCalls: 1
    })

    // adding a shared limit causes the next attempt on the unknown grant to be refused
    ledger.setLimit({ scope: 'shared' }, 'day', 1_000_000, null)
    expect(
      spend.reserve({
        ...call('profile-unknown', unknownGrant.token),
        launchId: 'launch-2',
        model: 'gpt-custom'
      })
    ).toEqual({ ok: false, reason: 'price-unavailable' })
    ledger.release()
  })
})
