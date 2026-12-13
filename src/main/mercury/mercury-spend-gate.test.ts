import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { LedgerSpendGate, MERCURY_CALLS_PER_TURN, MercuryTurnBusyError } from './mercury-spend-gate'
import { MercurySpendLedger, type MercuryAttempt } from './mercury-spend-ledger'

/** A call from an owner that sends no grant, which only an open owner turn can cover. */
const call = (profileKey: string): MercuryAttempt => {
  const id = randomUUID()
  return {
    profileKey,
    launchId: 'launch-1',
    grantToken: null,
    sessionId: null,
    admissionId: null,
    callId: id,
    attemptId: id,
    callKind: 'turn',
    parentCallId: null,
    model: 'claude-sonnet-5-5',
    shape: { requestBytes: 100, maxOutputTokens: 1024, imageBlocks: 0 }
  }
}

function gate(): { gate: LedgerSpendGate; ledger: MercurySpendLedger } {
  const ledger = new MercurySpendLedger({ directory: ':memory:', now: () => 1_000 })
  ledger.heartbeat()
  return { gate: new LedgerSpendGate(ledger), ledger }
}

describe('LedgerSpendGate', () => {
  it('keeps the same turn key on two profiles apart, so closing one never ends the other', () => {
    const { gate: spend } = gate()
    const closeA = spend.openOwnerTurn('profile-a', 'client-message-1')
    spend.openOwnerTurn('profile-b', 'client-message-1')

    closeA()

    expect(spend.reserve(call('profile-a'))).toEqual({ ok: false, reason: 'grant-missing' })
    expect(spend.reserve(call('profile-b'))).toMatchObject({ ok: true })
  })

  it('attributes every call to the one open turn and refuses a second turn instead of guessing', () => {
    const { gate: spend } = gate()
    const close = spend.openOwnerTurn('profile-a', 'turn-1')

    expect(() => spend.openOwnerTurn('profile-a', 'turn-2')).toThrow(MercuryTurnBusyError)
    // the same turn asked again, as a resent message is, shares its window and budget
    const closeAgain = spend.openOwnerTurn('profile-a', 'turn-1')
    for (let index = 0; index < MERCURY_CALLS_PER_TURN; index += 1) {
      expect(spend.reserve(call('profile-a'))).toMatchObject({ ok: true })
    }
    expect(spend.reserve(call('profile-a'))).toEqual({ ok: false, reason: 'grant-missing' })

    close()
    closeAgain()
    const closeNext = spend.openOwnerTurn('profile-a', 'turn-2')
    // a stale close from the earlier turn leaves the next one open
    close()
    expect(spend.reserve(call('profile-a'))).toMatchObject({ ok: true })
    closeNext()
  })

  it('settles each reservation once and keeps a call with unknown usage counted', () => {
    const { gate: spend, ledger } = gate()
    spend.openOwnerTurn('profile-a', 'turn-1')
    const first = spend.reserve(call('profile-a'))
    const second = spend.reserve(call('profile-a'))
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
