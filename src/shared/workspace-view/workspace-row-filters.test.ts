import { describe, expect, it } from 'vitest'
import {
  activeWorkspaceRowFilterKeys,
  countActiveWorkspaceFilters,
  countRowsWithoutTagSupport,
  filterWorkspaceRows,
  NO_WORKSPACE_ROW_FILTERS,
  type WorkspaceRowFactReader,
  type WorkspaceRowFilters
} from './workspace-row-filters'
import {
  buildWorkspaceRowComparator,
  CREATE_GRACE_MS,
  recentActivityWithCreateGrace
} from './workspace-row-sort'

type Row = { id: string; folder?: boolean; facts?: Partial<Record<string, boolean>> }

const read: WorkspaceRowFactReader<Row> = {
  isArchived: () => false,
  isFolderWorkspace: (row) => row.folder === true,
  repoId: () => 'repo',
  hostId: () => 'local',
  isOtherClient: (row) => row.facts?.otherClient === true,
  isDefaultBranch: (row) => row.facts?.defaultBranch === true,
  isAutomationCreated: (row) => row.facts?.automation === true,
  isCliCreated: (row) => row.facts?.cli === true,
  isDetachedHead: (row) => row.facts?.detached === true,
  isMainWorktree: (row) => row.facts?.main === true,
  isSleeping: (row) => row.facts?.sleeping !== false
}

const everyFilterOn: WorkspaceRowFilters = {
  hideSleepingWorkspaces: true,
  alwaysShowDefaultBranchWorkspace: false,
  hideDefaultBranchWorkspace: true,
  hideAutomationGeneratedWorkspaces: true,
  hideCliCreatedWorkspaces: true,
  hideDetachedHeadWorkspaces: true,
  hideWorkspacesFromOtherDevices: true,
  filterRepoIds: ['other-repo'],
  visibleHostIds: ['local'],
  tags: []
}

describe('filterWorkspaceRows', () => {
  it('keeps a folder workspace through every filter but the host and other-client ones', () => {
    expect(filterWorkspaceRows([{ id: 'f', folder: true }], everyFilterOn, read)).toHaveLength(1)
    expect(
      filterWorkspaceRows(
        [{ id: 'f', folder: true, facts: { otherClient: true } }],
        everyFilterOn,
        read
      )
    ).toHaveLength(0)
    expect(
      filterWorkspaceRows(
        [{ id: 'f', folder: true }],
        { ...everyFilterOn, visibleHostIds: [] },
        read
      )
    ).toHaveLength(0)
  })

  it('shows an awake row whose kind facts are missing', () => {
    const filters = { ...everyFilterOn, filterRepoIds: [] }
    expect(
      filterWorkspaceRows([{ id: 'r', facts: { sleeping: false } }], filters, read)
    ).toHaveLength(1)
  })
})

describe('buildWorkspaceRowComparator', () => {
  it('does not apply create grace to non-finite createdAt values', () => {
    expect(recentActivityWithCreateGrace(10, Number.NaN, 0)).toBe(10)
    expect(recentActivityWithCreateGrace(10, Number.POSITIVE_INFINITY, 0)).toBe(10)
  })

  it('holds the create-grace floor until exactly createdAt + CREATE_GRACE_MS', () => {
    expect(recentActivityWithCreateGrace(10, 0, CREATE_GRACE_MS - 1)).toBe(CREATE_GRACE_MS)
    expect(recentActivityWithCreateGrace(10, 0, CREATE_GRACE_MS)).toBe(10)
  })

  it('puts unranked rows after ranked ones under manual order, then by name', () => {
    const ranks: Record<string, number | null> = { a: null, b: 1, c: 5, d: null }
    const compare = buildWorkspaceRowComparator<string>('manual', {
      label: (id) => id,
      identity: (id) => id,
      repoLabel: () => '',
      recentActivity: () => 0,
      manualRank: (id) => ranks[id] ?? null,
      compareSmart: () => 0
    })
    expect(['d', 'a', 'b', 'c'].sort(compare)).toEqual(['c', 'b', 'a', 'd'])
  })
})

describe('active filters', () => {
  it('names every filter away from its default, which is what Clear resets', () => {
    expect(activeWorkspaceRowFilterKeys(NO_WORKSPACE_ROW_FILTERS)).toEqual([])
    // An absent exemption means on.
    expect(
      activeWorkspaceRowFilterKeys({
        ...NO_WORKSPACE_ROW_FILTERS,
        alwaysShowDefaultBranchWorkspace: undefined
      })
    ).toEqual([])
    expect(
      activeWorkspaceRowFilterKeys({
        ...NO_WORKSPACE_ROW_FILTERS,
        alwaysShowDefaultBranchWorkspace: false,
        hideWorkspacesFromOtherDevices: true,
        visibleHostIds: ['local']
      })
    ).toEqual([
      'alwaysShowDefaultBranchWorkspace',
      'hideWorkspacesFromOtherDevices',
      'visibleHostIds'
    ])
  })

  it('counts the exemption only while sleeping workspaces are swept, and known projects one each', () => {
    const exemptionOff = { ...NO_WORKSPACE_ROW_FILTERS, alwaysShowDefaultBranchWorkspace: false }
    expect(countActiveWorkspaceFilters(exemptionOff, [])).toBe(0)
    expect(countActiveWorkspaceFilters({ ...exemptionOff, hideSleepingWorkspaces: true }, [])).toBe(
      2
    )
    expect(
      countActiveWorkspaceFilters({ ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds: ['a', 'gone'] }, [
        'a',
        'b'
      ])
    ).toBe(1)
  })
})

describe('tag filter', () => {
  type TaggedRow = Row & { tags?: string[] }
  const taggedRead: WorkspaceRowFactReader<TaggedRow> = {
    ...read,
    isSleeping: () => false,
    tags: (row) => row.tags
  }
  const rows: TaggedRow[] = [
    { id: 'urgent', tags: ['Urgent', 'release-2.4'] },
    { id: 'release', tags: ['release-2.4'] },
    { id: 'plain', tags: [] },
    { id: 'older-host' },
    { id: 'folder', folder: true, tags: ['urgent'] }
  ]
  const ids = (tags: string[]) =>
    filterWorkspaceRows(rows, { ...NO_WORKSPACE_ROW_FILTERS, tags }, taggedRead).map(
      (row) => row.id
    )

  it('keeps every row, tagged or not, while no tag is selected', () => {
    expect(ids([])).toEqual(['urgent', 'release', 'plain', 'older-host', 'folder'])
  })

  it('keeps rows carrying any selected tag, matched by normalized name', () => {
    expect(ids(['urgent'])).toEqual(['urgent', 'folder'])
    expect(ids(['urgent', 'release-2.4'])).toEqual(['urgent', 'release', 'folder'])
  })

  it('drops a row from a host that reports no tags rather than reading it as untagged', () => {
    expect(ids(['urgent'])).not.toContain('older-host')
    expect(countRowsWithoutTagSupport(rows, taggedRead)).toBe(1)
  })

  it('counts the tag filter as one active filter', () => {
    expect(
      activeWorkspaceRowFilterKeys({ ...NO_WORKSPACE_ROW_FILTERS, tags: ['urgent', 'docs'] })
    ).toEqual(['tags'])
    expect(
      countActiveWorkspaceFilters({ ...NO_WORKSPACE_ROW_FILTERS, tags: ['urgent', 'docs'] }, [])
    ).toBe(1)
  })

  it('treats a reader with no tag facts as an older host', () => {
    expect(
      filterWorkspaceRows([{ id: 'x' }], { ...NO_WORKSPACE_ROW_FILTERS, tags: ['urgent'] }, read)
    ).toEqual([])
  })
})
