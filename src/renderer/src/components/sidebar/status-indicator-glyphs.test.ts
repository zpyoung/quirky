import { describe, expect, it } from 'vitest'
import { getWorktreeStatusLabel, type WorktreeStatus } from '@/lib/worktree-status'
import { STATUS_GLYPHS } from './status-indicator-glyphs'

describe('STATUS_GLYPHS', () => {
  const statuses: WorktreeStatus[] = [
    'working',
    'monitoring',
    'permission',
    'failed',
    'interrupted',
    'done',
    'active',
    'inactive',
    'unconfirmed'
  ]

  it('gives every worktree status its own shape so color is never the only cue', () => {
    expect(Object.keys(STATUS_GLYPHS)).toHaveLength(statuses.length)
    expect(new Set(statuses.map((status) => STATUS_GLYPHS[status])).size).toBe(statuses.length)
  })

  it.each(statuses)('has an accessible label for %s', (status) => {
    expect(getWorktreeStatusLabel(status)).not.toBe('')
  })
})
