import { describe, expect, it } from 'vitest'
import { getAutomationRunLastRunAt } from './automation-run-last-run-at'

describe('getAutomationRunLastRunAt', () => {
  it('uses the latest folded occurrence, not the first one a repeated refusal kept', () => {
    const folded = {
      dispatchedAt: null,
      startedAt: 100,
      createdAt: 100,
      occurrenceCount: 3,
      lastOccurrenceAt: 900
    }
    expect(getAutomationRunLastRunAt(folded)).toBe(900)
    expect(getAutomationRunLastRunAt({ ...folded, occurrenceCount: 1 })).toBe(100)
  })
})
