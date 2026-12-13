import { describe, expect, it } from 'vitest'
import {
  MERCURY_CALLS_PER_TURN,
  MercuryTurnBusyError,
  OwnerTurnSpendGate,
  type MercurySpendRequest
} from './mercury-spend-gate'

const call = (profileKey: string): MercurySpendRequest => ({
  profileKey,
  model: 'claude-sonnet-5-5',
  maxOutputTokens: 1024,
  requestBytes: 100
})

describe('OwnerTurnSpendGate', () => {
  it('keeps the same turn key on two profiles apart, so closing one never ends the other', () => {
    const gate = new OwnerTurnSpendGate()
    const closeA = gate.openOwnerTurn('profile-a', 'client-message-1')
    gate.openOwnerTurn('profile-b', 'client-message-1')

    closeA()

    expect(gate.reserve(call('profile-a'))).toEqual({ ok: false, reason: 'unattended-unmetered' })
    expect(gate.reserve(call('profile-b'))).toMatchObject({
      ok: true,
      reservation: { profileKey: 'profile-b', turnKey: 'client-message-1' }
    })
  })

  it('attributes every call to the one open turn and refuses a second turn instead of guessing', () => {
    const gate = new OwnerTurnSpendGate()
    const close = gate.openOwnerTurn('profile-a', 'turn-1')

    expect(() => gate.openOwnerTurn('profile-a', 'turn-2')).toThrow(MercuryTurnBusyError)
    // the same turn asked again, as a resent message is, shares its window and budget
    const closeAgain = gate.openOwnerTurn('profile-a', 'turn-1')
    for (let index = 0; index < MERCURY_CALLS_PER_TURN; index += 1) {
      expect(gate.reserve(call('profile-a'))).toMatchObject({ reservation: { turnKey: 'turn-1' } })
    }
    expect(gate.reserve(call('profile-a'))).toEqual({ ok: false, reason: 'turn-call-limit' })

    close()
    closeAgain()
    const closeNext = gate.openOwnerTurn('profile-a', 'turn-2')
    // a stale close from the earlier turn leaves the next one open
    close()
    expect(gate.reserve(call('profile-a'))).toMatchObject({ reservation: { turnKey: 'turn-2' } })
    closeNext()
  })

  it('settles each reservation once and keeps a call with unknown usage counted', () => {
    const gate = new OwnerTurnSpendGate()
    gate.openOwnerTurn('profile-a', 'turn-1')
    const first = gate.reserve(call('profile-a'))
    const second = gate.reserve(call('profile-a'))
    if (!first.ok || !second.ok) {
      throw new Error('both calls should be reserved')
    }
    expect(gate.uncertainOutputTokens()).toBe(2048)

    const reported = { inputTokens: 5, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 }
    gate.settle(first.reservation, reported)
    gate.settle(first.reservation, null)
    gate.settle(second.reservation, null)
    gate.settle(second.reservation, null)

    expect(gate.uncertainOutputTokens()).toBe(1024)
  })
})
