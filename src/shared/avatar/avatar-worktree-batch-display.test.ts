import { describe, expect, it } from 'vitest'
import { CLEANUP_CANDIDATES } from '../../../tests/fixtures/avatar-cleanup-round22'
import { avatarWorktreeBatchDisplay } from './avatar-worktree-batch-display'

describe('cleanup card checkout names', () => {
  it('keeps paths only when names would identify more than one checkout', () => {
    const first = CLEANUP_CANDIDATES[0]
    if (!first) {
      throw new Error('Missing round 22 checkout')
    }
    const second = {
      ...first,
      worktreeId: `${first.repoId}::/work/another-boss-wave-finish`,
      path: '/work/another-boss-wave-finish'
    }
    const display = avatarWorktreeBatchDisplay(
      'paired-host',
      [first, second],
      [first],
      [{ worktree: second.worktreeId, reason: 'You pinned this worktree' }]
    ).join('\n')
    const [kept, removed] = display.split('Remove only these worktrees:')
    expect(kept).toContain(`boss-wave-finish (${second.path})`)
    expect(kept).toContain('You pinned this worktree')
    expect(removed).toContain(`boss-wave-finish (${first.path})`)
    expect(removed).not.toContain(second.path)
    expect(display).toContain('Host: paired-host')
  })

  it('names the folder when a checkout is labelled only with its project name', () => {
    const base = CLEANUP_CANDIDATES[22]
    const named = CLEANUP_CANDIDATES[0]
    if (!base || !named) {
      throw new Error('Missing round 22 checkout')
    }
    const lines = avatarWorktreeBatchDisplay('local', [named, base], [named, base], [])
    expect(lines).toContain(
      '- workday-runewright / workday-runewright (/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-runewright/wrk17-sim/base)'
    )
    expect(lines).toContain('- workday-runewright / boss-wave-finish')
  })
})
