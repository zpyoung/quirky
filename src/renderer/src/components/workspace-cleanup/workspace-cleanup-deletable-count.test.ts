import { describe, expect, it } from 'vitest'
import { makeCandidate } from './workspace-cleanup-presentation-fixtures'
import { countDeletableCleanupCandidates } from './workspace-cleanup-deletable-count'

describe('countDeletableCleanupCandidates', () => {
  it('counts archived and idle workspaces that nothing blocks', () => {
    expect(
      countDeletableCleanupCandidates([
        makeCandidate({ worktreeId: 'a', reasons: ['archived'] }),
        makeCandidate({ worktreeId: 'b', reasons: ['idle-clean'] })
      ])
    ).toBe(2)
  })

  it('leaves out workspaces with unpushed work, other blockers or no inactivity reason', () => {
    expect(
      countDeletableCleanupCandidates([
        makeCandidate({ worktreeId: 'a', reasons: ['archived'], blockers: ['unpushed-commits'] }),
        makeCandidate({ worktreeId: 'b', reasons: ['idle-clean'], blockers: ['dismissed'] }),
        makeCandidate({ worktreeId: 'c', reasons: [] })
      ])
    ).toBe(0)
  })

  it('reads nothing before a scan has run', () => {
    expect(countDeletableCleanupCandidates(undefined)).toBe(0)
  })
})
