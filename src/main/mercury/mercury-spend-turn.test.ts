import { describe, expect, it } from 'vitest'
import { MercurySpendLedger } from './mercury-spend-ledger'
import { mercurySpendTurn, type MercurySpendTurnContext } from './mercury-spend-turn'

function turn(change: Partial<MercurySpendTurnContext> = {}) {
  const ledger = new MercurySpendLedger({ directory: ':memory:', now: () => 1_000 })
  ledger.heartbeat()
  const modes: boolean[] = []
  const spend = mercurySpendTurn({
    ledger,
    profileKey: 'profile-a',
    launchId: () => 'launch-1',
    actor: 'avatar',
    role: 'avatar',
    trigger: 'owner',
    turnKey: 'turn-1',
    model: 'claude-sonnet-5-5',
    assignmentId: null,
    parentGrantHash: null,
    capMicros: null,
    onMode: (hard) => modes.push(hard),
    ...change
  })
  const authorize = (hard: boolean) =>
    spend.authorize({ sessionId: 'sess_01', submissionId: 'submit-1', hard })
  return { ledger, spend, authorize, modes }
}

describe('mercurySpendTurn', () => {
  it('mints one grant for a turn on a metering owner, and the same one when it is sent again', () => {
    const { authorize, ledger } = turn()

    const first = authorize(true)
    expect(first).toMatchObject({ token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) })
    expect(authorize(true)).toEqual(first)
    ledger.release()
  })

  it('refuses a turn you sent on a paid route when the owner does not meter, before anything is sent', () => {
    const { authorize, modes, ledger } = turn()

    expect(authorize(false)).toEqual({ refused: 'grant-missing' })
    expect(modes).toEqual([false])
    ledger.release()
  })

  it('refuses the same turn once an owner that metered it reports it no longer does', () => {
    const { authorize, ledger } = turn()

    expect(authorize(true)).toHaveProperty('token')
    expect(authorize(false)).toEqual({ refused: 'grant-missing' })
    ledger.release()
  })

  it('lets a turn you sent run on an owner with no paid route, where no call can be billed', () => {
    const { authorize, ledger } = turn({ launchId: () => null })

    expect(authorize(false)).toEqual({ token: null })
    ledger.release()
  })

  it('refuses work you did not send without hard limits, even with no paid route', () => {
    const unattended = turn({ launchId: () => null, trigger: 'unattended' })
    const assigned = turn({ launchId: () => null, assignmentId: 'assignment-1' })

    expect(unattended.authorize(false)).toEqual({ refused: 'grant-missing' })
    expect(assigned.authorize(false)).toEqual({ refused: 'grant-missing' })
    unattended.ledger.release()
    assigned.ledger.release()
  })

  it('forwards provider and billing to mintGrant, allowing flat unattended and guarding unknown rates', () => {
    const flat = turn({
      provider: 'openai-codex',
      model: 'gpt-5-codex',
      trigger: 'unattended',
      billing: { kind: 'flat' }
    })
    expect(flat.authorize(true)).toMatchObject({
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)
    })
    expect(flat.authorize(false)).toEqual({ refused: 'grant-missing' })
    flat.ledger.release()

    const unknown = turn({
      provider: 'openrouter',
      model: 'openai/gpt-5-preview',
      billing: { kind: 'token' }
    })
    expect(unknown.authorize(true)).toHaveProperty('token')
    unknown.ledger.setLimit({ scope: 'shared' }, 'day', 1_000_000, null)
    const blocked = mercurySpendTurn({
      ledger: unknown.ledger,
      profileKey: 'profile-a',
      launchId: () => 'launch-1',
      actor: 'avatar',
      role: 'avatar',
      trigger: 'owner',
      turnKey: 'turn-2',
      model: 'openai/gpt-5-preview',
      provider: 'openrouter',
      billing: { kind: 'token' },
      assignmentId: null,
      parentGrantHash: null,
      capMicros: null,
      onMode: () => {}
    })
    expect(
      blocked.authorize({ sessionId: 'sess_01', submissionId: 'submit-2', hard: true })
    ).toEqual({ refused: 'price-unavailable' })
    unknown.ledger.release()
  })
})
