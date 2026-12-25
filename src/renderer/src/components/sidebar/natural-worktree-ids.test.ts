import { describe, expect, it } from 'vitest'
import { PINNED_GROUP_KEY, getViewSectionKey } from '../../../../shared/sidebar-list/group-keys'
import { getNaturalWorktreeIds, isCopyForDrag } from './natural-worktree-ids'

const item = (id: string, sectionKey: string) => ({
  type: 'item' as const,
  sectionKey,
  worktree: { id }
})

describe('getNaturalWorktreeIds', () => {
  it('collects item rows outside the pinned section', () => {
    expect([...getNaturalWorktreeIds([item('a', 'group-1'), item('b', 'group-2')])]).toEqual([
      'a',
      'b'
    ])
  })

  it('excludes a pinned duplicate that also renders in its natural group', () => {
    const rows = [item('a', PINNED_GROUP_KEY), item('a', 'group-1'), item('b', PINNED_GROUP_KEY)]

    const ids = getNaturalWorktreeIds(rows)

    expect(ids.has('a')).toBe(true)
    expect(ids.has('b')).toBe(false)
  })

  it('ignores every non-item row type', () => {
    const rows = [
      { type: 'header', key: 'k' },
      { type: 'host-header' },
      { type: 'imported-worktrees-card' },
      { type: 'new-external-worktrees-inbox' },
      { type: 'pending-creation' },
      { type: 'folder-workspace' },
      item('a', 'group-1')
    ]

    expect([...getNaturalWorktreeIds(rows)]).toEqual(['a'])
  })

  it('returns an empty set for no rows', () => {
    expect(getNaturalWorktreeIds([]).size).toBe(0)
  })
})

describe('isCopyForDrag', () => {
  it('never drags from a saved-view section, even when it is the only copy showing', () => {
    const copy = item('a', getViewSectionKey('urgent'))
    const natural = getNaturalWorktreeIds([copy])

    expect(natural.size).toBe(0)
    expect(isCopyForDrag(copy, natural)).toBe(true)
  })

  it('still drags a pinned row whose own place is not showing', () => {
    const pinned = item('a', PINNED_GROUP_KEY)
    expect(isCopyForDrag(pinned, new Set())).toBe(false)
    expect(isCopyForDrag(pinned, new Set(['a']))).toBe(true)
  })
})
