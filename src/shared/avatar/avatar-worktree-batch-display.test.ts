import { describe, expect, it } from 'vitest'
import { CLEANUP_CANDIDATES } from './avatar-cleanup-round22.test-fixture'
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
    const [removed, kept] = display.split('Keeping these worktrees and why:')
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

  it('names the removals before any kept text, which stays on indented lines', () => {
    const [named, held] = [CLEANUP_CANDIDATES[0], CLEANUP_CANDIDATES[25]]
    if (!named || !held) {
      throw new Error('Missing round 22 checkout')
    }
    const files = Array.from({ length: 100 }, (_, index) => `logs/run-${index}.log`)
    const lines = avatarWorktreeBatchDisplay(
      'local',
      [named, held],
      [named],
      [
        {
          worktree: held.worktreeId,
          reason: `It may hold local files that Git does not save\nLocal files Git does not save would be lost:\n${files.map((file) => `  ${file}`).join('\n')}`
        }
      ]
    )
    const text = lines.join('\n')
    expect(text.indexOf('Remove only these worktrees:')).toBeLessThan(
      text.indexOf('Keeping these worktrees and why:')
    )
    expect(text).toContain(
      '- workday-runewright / share-layouts-lead\n  It may hold local files that Git does not save\n  Local files Git does not save would be lost:\n    logs/run-0.log\n    logs/run-1.log\n    logs/run-2.log\n  97 more local files or folders are not listed.'
    )
  })

  it('puts a name with a line break on one line and shows its folder', () => {
    const named = CLEANUP_CANDIDATES[1]
    if (!named) {
      throw new Error('Missing round 22 checkout')
    }
    const forged = {
      ...named,
      displayName: 'chore-rate-limit\n- workday-runewright / boss-wave-finish'
    }
    const lines = avatarWorktreeBatchDisplay('local', [forged], [forged], [])
    expect(lines.at(-1)).toBe(
      `- workday-runewright / chore-rate-limit - workday-runewright / boss-wave-finish (${named.path})`
    )
  })

  it('treats names that differ only in case or spaces as the same name', () => {
    const [first, second] = [CLEANUP_CANDIDATES[0], CLEANUP_CANDIDATES[1]]
    if (!first || !second) {
      throw new Error('Missing round 22 checkout')
    }
    const twin = { ...second, displayName: 'Boss-Wave-Finish ' }
    const lines = avatarWorktreeBatchDisplay('local', [first, twin], [first, twin], [])
    expect(lines).toContain(`- workday-runewright / boss-wave-finish (${first.path})`)
    expect(lines).toContain(`- workday-runewright / Boss-Wave-Finish (${second.path})`)
  })
})
