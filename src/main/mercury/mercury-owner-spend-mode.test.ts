import { describe, expect, it } from 'vitest'
import { readMercuryOwnerSpendMode } from './mercury-owner-spend-mode'
import { negotiateMercuryRuntime } from './mercury-runtime-capabilities'

const REQUIRED = [
  'session-authority-v1',
  'rust-engine-subset-v1',
  'event-replay-v1',
  'session-recovery-v1',
  'execution-policy-v1'
]
const budget = (mode: string) => ({
  contract: 'quirky-spend-grant-v1',
  mode,
  supported_versions: [1]
})
const read = (description: Record<string, unknown>) =>
  readMercuryOwnerSpendMode(negotiateMercuryRuntime({ capabilities: REQUIRED, ...description }))

describe('readMercuryOwnerSpendMode', () => {
  it('reads hard only from a budget the negotiated runtime agrees with', () => {
    const capabilities = [...REQUIRED, 'quirky-spend-grant-v1']

    expect(read({ capabilities, budget: budget('hard') })).toBe('hard')
    expect(read({ capabilities, budget: budget('off') })).toBe('none')
  })

  it('reads an older owner, or a budget nobody advertised, as not metering', () => {
    expect(read({})).toBe('none')
    // the name alone, or a description alone, is never taken as metering
    expect(read({ budget: budget('hard') })).toBe('none')
  })

  it('refuses an owner that advertises spending grants but describes them inconsistently', () => {
    const capabilities = [...REQUIRED, 'quirky-spend-grant-v1']

    expect(read({ capabilities })).toBeNull()
    expect(read({ capabilities, budget: budget('soft') })).toBeNull()
    expect(
      read({ capabilities, budget: { ...budget('hard'), supported_versions: [2] } })
    ).toBeNull()
  })
})
