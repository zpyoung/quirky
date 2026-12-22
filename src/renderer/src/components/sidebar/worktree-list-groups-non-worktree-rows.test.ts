import { describe, expect, it } from 'vitest'
import { PINNED_GROUP_KEY } from '../../../../shared/sidebar-list/group-keys'
import type { Row } from '../../../../shared/sidebar-list/row-types'
import type { Repo } from '../../../../shared/repo-types'
import {
  buildSidebarRows,
  headerKeys,
  itemRows,
  makeDetectedWorktree,
  repo,
  worktree,
  type SidebarRowsOptions
} from './worktree-list-groups-test-fixtures'

const repoTwo: Repo = { ...repo, id: 'repo-2', displayName: 'auth-service' }
const pinned = { ...worktree, id: 'wt-pinned', isPinned: true }
const pinnedOneA = { ...worktree, id: 'repo-1-pinned-a', isPinned: true }
const pinnedTwo = {
  ...worktree,
  id: 'repo-2-pinned',
  repoId: repoTwo.id,
  isPinned: true,
  displayName: 'auth-main'
}
const pinnedOneB = { ...worktree, id: 'repo-1-pinned-b', isPinned: true }
const twoRepoPinned: SidebarRowsOptions = {
  repos: [repo, repoTwo],
  imported: [
    [repo, [makeDetectedWorktree({ id: 'hidden-one' })]],
    [repoTwo, [makeDetectedWorktree({ id: 'hidden-two', repoId: repoTwo.id })]]
  ]
}
const oneImported: SidebarRowsOptions['imported'] = [[repo, [makeDetectedWorktree()]]]
const oneInbox: SidebarRowsOptions['inbox'] = [[repo, [makeDetectedWorktree()]]]

const REPO_GROUP_CARD = {
  type: 'imported-worktrees-card',
  key: 'imported-worktrees-card:repo-group:repo-1',
  placement: 'repo-group'
}
const INBOX_ROW = {
  type: 'new-external-worktrees-inbox',
  key: 'new-external-worktrees-inbox:repo-1'
}

function cards(rows: Row[]): Row[] {
  return rows.filter((row) => row.type === 'imported-worktrees-card')
}

function unpinnedSectionItems(rows: Row[]): Row[] {
  return itemRows(rows).filter((row) => row.sectionKey !== PINNED_GROUP_KEY)
}

function pinnedItem(id: string): unknown {
  return expect.objectContaining({
    type: 'item',
    sectionKey: PINNED_GROUP_KEY,
    worktree: expect.objectContaining({ id })
  })
}

describe('imported worktrees cards', () => {
  it('emits an imported worktrees card at the top of repo-group rows', () => {
    const hidden = [
      makeDetectedWorktree({ id: 'hidden-1', displayName: 'payments-refactor' }),
      makeDetectedWorktree({ id: 'hidden-2', displayName: 'auth-cache-debug' }),
      makeDetectedWorktree({ id: 'hidden-3', displayName: 'legacy-oauth-fix' })
    ]

    expect(buildSidebarRows('repo', [worktree], { imported: [[repo, hidden]] })).toMatchObject([
      { type: 'header', key: 'repo:repo-1' },
      {
        ...REPO_GROUP_CARD,
        repo: { id: 'repo-1' },
        hiddenWorktrees: [{ id: 'hidden-1' }, { id: 'hidden-2' }, { id: 'hidden-3' }]
      },
      { type: 'item', worktree: { id: 'wt-1' } }
    ])
  })

  it.each([
    ['imported worktrees card', { imported: oneImported }],
    ['new external worktrees inbox row', { inbox: oneInbox }]
  ])('suppresses the %s when the repo group is collapsed', (_label, options) => {
    const rows = buildSidebarRows('repo', [worktree], { ...options, collapsed: ['repo:repo-1'] })

    expect(rows).toMatchObject([{ type: 'header', key: 'repo:repo-1' }])
  })

  it.each([
    ['imported worktrees card', { imported: oneImported }, REPO_GROUP_CARD],
    ['inbox row', { inbox: oneInbox }, INBOX_ROW]
  ])(
    'emits a repo header and %s when no visible worktree rows remain',
    (_label, options, expected) => {
      expect(buildSidebarRows('repo', [], options)).toMatchObject([
        { type: 'header', key: 'repo:repo-1' },
        expected
      ])
    }
  )

  it('emits an empty ungrouped repo placeholder before imported cards are merged', () => {
    const rows = buildSidebarRows('repo', [], {
      repoOrder: [repo.id],
      placeholderRepoIds: [repo.id],
      imported: oneImported
    })

    expect(rows).toMatchObject([
      { type: 'header', key: 'repo:repo-1', label: 'quirky' },
      REPO_GROUP_CARD
    ])
  })

  it('skips stale empty placeholder repo ids that are absent from repoMap', () => {
    expect(buildSidebarRows('repo', [], { repos: [], placeholderRepoIds: [repo.id] })).toEqual([])
  })

  it('keeps hidden unpinned worktrees discoverable outside repo grouping', () => {
    const rows = buildSidebarRows('workspace-status', [worktree], { imported: oneImported })

    expect(rows.at(-1)).toMatchObject({ type: 'imported-worktrees-card', repo: { id: repo.id } })
  })

  it('places non-repo imported fallbacks after each repo last pinned row when expanded', () => {
    const rows = buildSidebarRows('none', [pinnedOneA, pinnedTwo, pinnedOneB], twoRepoPinned)

    expect(
      rows.map((row) =>
        row.type === 'item'
          ? row.worktree.id
          : row.type === 'imported-worktrees-card'
            ? `${row.placement}:${row.repo.id}`
            : row.key
      )
    ).toEqual([
      'pinned',
      'repo-1-pinned-a',
      'repo-2-pinned',
      'pinned-fallback:repo-2',
      'repo-1-pinned-b',
      'pinned-fallback:repo-1'
    ])
  })

  it('places collapsed non-repo imported fallbacks after Pinned in pinned repo order', () => {
    const rows = buildSidebarRows('workspace-status', [pinnedOneA, pinnedTwo, pinnedOneB], {
      ...twoRepoPinned,
      collapsed: [PINNED_GROUP_KEY]
    })

    expect(rows).toMatchObject([
      { type: 'header', key: PINNED_GROUP_KEY, count: 3 },
      { type: 'imported-worktrees-card', placement: 'pinned-fallback', repo: { id: repo.id } },
      { type: 'imported-worktrees-card', placement: 'pinned-fallback', repo: { id: repoTwo.id } }
    ])
  })

  it('emits imported worktree cards in repo groups when visible rows are pinned', () => {
    const rows = buildSidebarRows('repo', [pinnedOneA, pinnedTwo, pinnedOneB], twoRepoPinned)

    expect(cards(rows)).toMatchObject([
      { key: 'imported-worktrees-card:repo-group:repo-1', placement: 'repo-group' },
      { key: 'imported-worktrees-card:repo-group:repo-2', placement: 'repo-group' }
    ])
    expect(unpinnedSectionItems(rows)).toEqual([])
    expect(rows).toEqual(
      expect.arrayContaining([
        pinnedItem('repo-1-pinned-a'),
        pinnedItem('repo-1-pinned-b'),
        pinnedItem('repo-2-pinned')
      ])
    )
  })

  it('duplicates pinned worktrees into repo groups when the policy allows it', () => {
    const rows = buildSidebarRows('repo', [pinned], {
      showPinnedInGroups: true,
      imported: oneImported
    })

    expect(rows).toEqual(
      expect.arrayContaining([
        pinnedItem('wt-pinned'),
        expect.objectContaining({
          type: 'item',
          sectionKey: `repo:${repo.id}`,
          worktree: expect.objectContaining({ id: 'wt-pinned' })
        })
      ])
    )
  })

  it('places one imported notice outside All when expanded and in Pinned when All is collapsed', () => {
    const options = { showPinnedInGroups: true, imported: oneImported }
    const expanded = buildSidebarRows('none', [pinned], options)
    const collapsedAll = buildSidebarRows('none', [pinned], { ...options, collapsed: ['all'] })

    expect(cards(expanded)).toMatchObject([{ placement: 'outside-project', repo: { id: repo.id } }])
    expect(cards(collapsedAll)).toMatchObject([
      { placement: 'pinned-fallback', repo: { id: repo.id } }
    ])
  })

  it('suppresses pinned imported worktree fallback when the repo has visible unpinned rows', () => {
    const rows = buildSidebarRows('repo', [pinned, worktree], { imported: oneImported })

    expect(cards(rows)).toMatchObject([{ placement: 'repo-group' }])
  })

  it('keeps repo imported worktree cards visible when Pinned is collapsed', () => {
    const rows = buildSidebarRows('repo', [pinned], {
      collapsed: ['pinned'],
      imported: oneImported
    })

    expect(rows).toMatchObject([
      { type: 'header', key: 'pinned' },
      { type: 'header', key: 'repo:repo-1' },
      { type: 'imported-worktrees-card', placement: 'repo-group' }
    ])
    expect(unpinnedSectionItems(rows)).toEqual([])
  })
})

describe('new external worktrees inbox rows', () => {
  it('emits a new external worktrees inbox row before repo worktree rows', () => {
    const inboxWorktrees = [
      makeDetectedWorktree({ id: 'inbox-1', displayName: 'payments-refactor' }),
      makeDetectedWorktree({ id: 'inbox-2', displayName: 'auth-cache-debug' })
    ]

    expect(buildSidebarRows('repo', [worktree], { inbox: [[repo, inboxWorktrees]] })).toMatchObject(
      [
        { type: 'header', key: 'repo:repo-1' },
        {
          ...INBOX_ROW,
          repo: { id: 'repo-1' },
          inboxWorktrees: [{ id: 'inbox-1' }, { id: 'inbox-2' }]
        },
        { type: 'item', worktree: { id: 'wt-1' } }
      ]
    )
  })

  it('keeps the inbox group when the repo only has a pinned worktree', () => {
    const rows = buildSidebarRows('repo', [pinned], { inbox: oneInbox })

    expect(rows).toEqual(
      expect.arrayContaining([
        pinnedItem(pinned.id),
        expect.objectContaining({ type: 'header', key: `repo:${repo.id}` }),
        expect.objectContaining(INBOX_ROW)
      ])
    )
    expect(
      itemRows(rows).some(
        (row) => row.sectionKey === `repo:${repo.id}` && row.worktree.id === pinned.id
      )
    ).toBe(false)
  })

  it('does not emit new external worktrees inbox rows outside repo grouping', () => {
    const rows = buildSidebarRows('workspace-status', [worktree], { inbox: oneInbox })

    expect(rows.some((row) => row.type === 'new-external-worktrees-inbox')).toBe(false)
  })
})

describe('pending creations', () => {
  const pending = [{ creationId: 'c1', repoId: repo.id }]

  it('nests a pending creation under its repo, above the repo worktrees', () => {
    const rows = buildSidebarRows('repo', [worktree], { pending })

    const types = rows.map((row) => row.type)
    const headerIndex = types.indexOf('header')
    const pendingIndex = rows.findIndex(
      (row) => row.type === 'pending-creation' && row.creationId === 'c1'
    )
    expect(headerIndex).toBeGreaterThanOrEqual(0)
    expect(pendingIndex).toBe(headerIndex + 1)
    expect(pendingIndex).toBeLessThan(types.indexOf('item'))
  })

  it('creates a repo group for a pending creation in a repo with no worktrees yet', () => {
    const rows = buildSidebarRows('repo', [], { pending })

    expect(rows.map((row) => row.type)).toEqual(['header', 'pending-creation'])
    expect(headerKeys(rows)).toEqual([`repo:${repo.id}`])
  })

  it('keeps a pending creation visible when its repo metadata is temporarily missing', () => {
    expect(buildSidebarRows('repo', [], { repos: [], pending })).toMatchObject([
      { type: 'header', key: `repo:${repo.id}`, label: 'Unknown' },
      { type: 'pending-creation', creationId: 'c1', repo: undefined }
    ])
  })

  it('surfaces pending creations at the top for non-repo groupings', () => {
    const rows = buildSidebarRows('none', [worktree], { pending })

    expect(rows[0]).toMatchObject({ type: 'pending-creation', creationId: 'c1' })
  })
})
