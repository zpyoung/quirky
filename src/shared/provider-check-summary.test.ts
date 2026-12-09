import { describe, expect, it } from 'vitest'
import {
  getProviderChecksLabel,
  getProviderChecksOutcome,
  summarizeProviderChecks
} from './provider-check-summary'

const done = (conclusion: string) => ({ status: 'completed', conclusion })

describe('provider check summary', () => {
  it('reads an all-cancelled head as cancelled, not failing', () => {
    const summary = summarizeProviderChecks([done('cancelled'), done('success')])
    expect(summary).toMatchObject({ state: 'failure', failed: 1, cancelled: 1 })
    expect(getProviderChecksOutcome(summary)).toBe('cancelled')
    expect(getProviderChecksLabel(summary)).toBe('Cancelled')
  })

  it('keeps a genuine failure failing next to a cancelled run', () => {
    const summary = summarizeProviderChecks([done('cancelled'), done('failure')])
    expect(getProviderChecksOutcome(summary)).toBe('failure')
    expect(getProviderChecksLabel(summary)).toBe('1 failing')
  })

  it('counts a stale run as failed and an approval gate as pending', () => {
    expect(summarizeProviderChecks([done('stale')]).failed).toBe(1)
    expect(summarizeProviderChecks([done('action_required')])).toMatchObject({
      state: 'pending',
      failed: 0,
      pending: 1,
      actionRequired: 1
    })
  })

  it('ignores cancellation detail a legacy summary does not carry', () => {
    const legacy = {
      state: 'failure',
      total: 2,
      passed: 1,
      failed: 1,
      pending: 0,
      neutral: 0
    } as const
    expect(getProviderChecksOutcome(legacy)).toBe('failure')
  })
})
