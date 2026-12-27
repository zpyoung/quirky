import { describe, expect, it } from 'vitest'
import { ideaFor } from './change-idea'
import type { PatternContrast } from './task-units'

const terms = {
  spendLimitMicros: 1_000_000,
  environment: 'test environment',
  providers: 'test providers',
  attemptCostMicros: 10_000,
  until: '2027-01-01'
}
const resetVsRetry: PatternContrast = {
  kind: 'intervention',
  taken: 'retry',
  instead: 'context-reset'
}
const researchVsRetry: PatternContrast = {
  kind: 'intervention',
  taken: 'retry',
  instead: 'research'
}

describe('ideaFor', () => {
  it('templates the two new pipeline patterns as reviewer objectives', () => {
    expect(ideaFor('wasted-review-rounds', terms)?.change).toMatchObject({
      kind: 'objective',
      parts: ['reviewer']
    })
    expect(ideaFor('pr-failure-risk', terms)?.change).toMatchObject({
      kind: 'objective',
      parts: ['reviewer']
    })
  })

  it('words an answer comparison after the two answers, not the pattern', () => {
    expect(ideaFor('trace-repeated-check-failure', terms, resetVsRetry)?.title).toBe(
      'Reset the context instead of retrying'
    )
    expect(ideaFor('trace-repeated-check-failure', terms, researchVsRetry)?.statement).toContain(
      'Reading more of the work'
    )
    expect(ideaFor('trace-repeated-check-failure', terms)?.statement).toContain(
      'when a check fails twice'
    )
  })

  it('refuses an answer comparison nobody words yet', () => {
    expect(
      ideaFor('trace-repeated-check-failure', terms, {
        kind: 'intervention',
        taken: 'steered',
        instead: 'retry'
      })
    ).toBeNull()
  })
})
