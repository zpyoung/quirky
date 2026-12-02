import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repo-types'
import type { UnreadSource } from '../../../shared/worktree/unread-source'
import { writeUnreadFlag } from './sort-stamp-records'

const WT = 'repo-1::/wt'
const workspace = { worktreeId: WT, sshHostId: null }

type Row = { lastActivityAt: number; isUnread?: boolean; unreadSource?: UnreadSource | null }

function store(initial: Row = { lastActivityAt: 0 }) {
  const row = { ...initial }
  const repos: Repo[] = [
    { id: 'repo-1', path: '/wt', displayName: 'wt', badgeColor: '#000', addedAt: 1 }
  ]
  return {
    row,
    getRepos: () => repos,
    getWorktreeMeta: (id: string) => (id === WT ? row : undefined),
    setWorktreeMeta: (_target: unknown, updates: Partial<Row>) => Object.assign(row, updates)
  }
}

describe('writeUnreadFlag source', () => {
  it('records the source that raised the flag', () => {
    const s = store()
    expect(writeUnreadFlag(s, workspace, true, 'bell')).toBe(true)
    expect(s.row).toMatchObject({ isUnread: true, unreadSource: 'bell' })
  })

  it('upgrades a bell to agent news and never downgrades it back', () => {
    const s = store({ lastActivityAt: 0, isUnread: true, unreadSource: 'bell' })
    expect(writeUnreadFlag(s, workspace, true, 'agent')).toBe(true)
    expect(s.row.unreadSource).toBe('agent')
    expect(writeUnreadFlag(s, workspace, true, 'bell')).toBe(false)
    expect(s.row.unreadSource).toBe('agent')
  })

  it('keeps a user mark above agent news', () => {
    const s = store({ lastActivityAt: 0, isUnread: true, unreadSource: 'user' })
    expect(writeUnreadFlag(s, workspace, true, 'agent')).toBe(false)
    expect(s.row.unreadSource).toBe('user')
  })

  it('leaves the source unknown when an older client raised the flag', () => {
    const s = store({ lastActivityAt: 0, isUnread: true })
    expect(writeUnreadFlag(s, workspace, true, 'bell')).toBe(false)
    expect(s.row.unreadSource).toBeUndefined()
  })

  it('clears the source when the flag lowers', () => {
    const s = store({ lastActivityAt: 0, isUnread: true, unreadSource: 'agent' })
    expect(writeUnreadFlag(s, workspace, false)).toBe(true)
    expect(s.row).toMatchObject({ isUnread: false, unreadSource: null })
  })
})
