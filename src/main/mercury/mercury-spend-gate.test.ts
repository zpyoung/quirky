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
})
