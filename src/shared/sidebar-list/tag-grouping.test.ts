import { describe, expect, it } from 'vitest'
import type { Repo } from '../repo-types'
import type { Worktree } from '../worktree/types'
import { buildInheritedTagIndex, type WorkspaceTagReader } from '../worktree-tags/inherited-tags'
import { getGroupKeysForWorktree } from './worktree-group-keys'
import type { GroupHeaderRow } from './row-types'
import { planSidebarRows } from './sidebar-row-plan'
import { UNTAGGED_GROUP_KEY } from './tag-group-keys'

function worktree(id: string, tags?: string[]): Worktree {
  return {
    id,
    repoId: 'repo',
    path: `/repo/${id}`,
    head: 'abc',
    branch: `refs/heads/${id}`,
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...(tags ? { tags } : {})
  }
}

const REPO: Repo = { id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }

function tagRows(worktrees: Worktree[], workspaceTags?: WorkspaceTagReader) {
  const plan = planSidebarRows({
    groupBy: 'tag',
    worktrees,
    workspaceTags,
    repoMap: new Map([[REPO.id, REPO]]),
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById: {},
    worktreeMap: new Map(worktrees.map((item) => [item.id, item])),
    nestLineage: false,
    projectGroups: [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [],
    defaultHostId: 'local',
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds: []
  })
  return plan.render(new Set())
}

function sections(rows: ReturnType<typeof tagRows>): { header: GroupHeaderRow; cards: string[] }[] {
  const result: { header: GroupHeaderRow; cards: string[] }[] = []
  for (const row of rows) {
    if (row.type === 'header') {
      result.push({ header: row, cards: [] })
    } else if (row.type === 'item') {
      result.at(-1)?.cards.push(row.worktree.id)
    }
  }
  return result
}

describe('Group by tag', () => {
  it('files a card under its project’s tags as well as its own, and never under Untagged then', () => {
    const inherited = buildInheritedTagIndex([{ ...REPO, tags: ['service'] }], [])
    const rows = tagRows([worktree('own', ['urgent']), worktree('plain', [])], inherited)
    expect(sections(rows).map(({ header, cards }) => [header.label, cards])).toEqual([
      ['service', ['own', 'plain']],
      ['urgent', ['own']]
    ])
  })

  const retry = worktree('retry-queue', ['urgent', 'release-2.4'])
  const csv = worktree('export-csv', ['release-2.4'])
  const docs = worktree('docs-refresh', [])

  it('lists a worktree under each of its tags with Untagged last', () => {
    const grouped = sections(tagRows([retry, csv, docs]))
    expect(grouped.map(({ header, cards }) => [header.label ?? header.icon.kind, cards])).toEqual([
      ['release-2.4', ['retry-queue', 'export-csv']],
      ['urgent', ['retry-queue']],
      ['untagged', ['docs-refresh']]
    ])
    expect(grouped.at(-1)?.header.key).toBe(UNTAGGED_GROUP_KEY)
  })

  it('keys each occurrence by its section so one worktree can appear twice', () => {
    const rows = tagRows([retry])
    const keys = rows.flatMap((row) => (row.type === 'item' ? [row.rowKey] : []))
    expect(new Set(keys).size).toBe(2)
  })

  it('files a row from a host that reports no tags under Untagged', () => {
    const grouped = sections(tagRows([worktree('from-older-host', undefined)]))
    expect(grouped).toHaveLength(1)
    expect(grouped[0].header.key).toBe(UNTAGGED_GROUP_KEY)
  })

  it('merges tags that differ only by case into one section', () => {
    const grouped = sections(tagRows([worktree('a', ['Urgent']), worktree('b', ['urgent'])]))
    expect(grouped).toHaveLength(1)
    expect(grouped[0].cards).toEqual(['a', 'b'])
  })

  it('returns every tag key for a row, for reveal and collapse', () => {
    expect(getGroupKeysForWorktree('tag', retry, new Map(), null)).toEqual([
      'tag:urgent',
      'tag:release-2.4'
    ])
    expect(getGroupKeysForWorktree('tag', docs, new Map(), null)).toEqual([UNTAGGED_GROUP_KEY])
  })
})
