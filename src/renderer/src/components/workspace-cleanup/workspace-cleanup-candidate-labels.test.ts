import { describe, expect, it } from 'vitest'
import { NOW, makeCandidate } from './workspace-cleanup-presentation-fixtures'
import { getWorkspaceCleanupReasonSentence } from './workspace-cleanup-candidate-labels'

const DAY = 24 * 60 * 60 * 1000

function candidateIdle(days: number, overrides: Parameters<typeof makeCandidate>[0] = {}) {
  return makeCandidate({ lastActivityAt: NOW - days * DAY, ...overrides })
}

describe('getWorkspaceCleanupReasonSentence', () => {
  it('says how long a clean archived workspace has waited and that nothing is unpushed', () => {
    const candidate = candidateIdle(9, {
      reasons: ['archived'],
      git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW }
    })
    expect(getWorkspaceCleanupReasonSentence(candidate, NOW)).toBe(
      'Archived 9 days ago, nothing unpushed'
    )
  })

  it('says how long a clean workspace has been idle', () => {
    const candidate = candidateIdle(34, {
      reasons: ['idle-clean'],
      git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW }
    })
    expect(getWorkspaceCleanupReasonSentence(candidate, NOW)).toBe('Idle 34 days, clean')
  })

  it('leads with unpushed commits, which is the thing to weigh before deleting', () => {
    const candidate = candidateIdle(10, {
      reasons: ['archived'],
      git: { clean: true, upstreamAhead: 2, upstreamBehind: 0, checkedAt: NOW }
    })
    expect(getWorkspaceCleanupReasonSentence(candidate, NOW)).toBe('Has 2 unpushed commits')
  })

  it('stays silent when no inactivity reason applies', () => {
    expect(getWorkspaceCleanupReasonSentence(candidateIdle(1, { reasons: [] }), NOW)).toBeNull()
  })
})
