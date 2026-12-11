import { describe, expect, it } from 'vitest'
import { antigravityAccountStateSchema } from './provider-account-operations'

const account = { id: 'agy-one', email: 'one@example.test' }
const selection = { selectedAccountId: account.id, activeAccountId: account.id }

describe('Antigravity account list', () => {
  it('keeps the host quota on its saved account without inventing usage for older rows', () => {
    const usage = {
      updatedAt: 50,
      buckets: [
        {
          name: 'Weekly',
          windowMinutes: 10_080,
          usedPercent: 41,
          resetsAt: 30_000,
          resetDescription: null
        }
      ]
    }
    const parsed = antigravityAccountStateSchema.parse({
      ...selection,
      accounts: [
        { ...account, usage },
        { id: 'agy-two', email: null }
      ]
    })
    expect(parsed.accounts).toEqual([
      { ...account, usage },
      { id: 'agy-two', email: null }
    ])
  })

  it('keeps account selection usable when a newer host sends an unknown usage shape', () => {
    expect(
      antigravityAccountStateSchema.parse({
        ...selection,
        accounts: [{ ...account, usage: { updatedAt: 50, futureReport: {} } }]
      })
    ).toMatchObject({ ...selection, accounts: [account] })
  })
})
