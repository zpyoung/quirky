import { describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../folder-workspace-worktree'
import type { ProjectGroup } from '../project-group-types'
import type { Repo } from '../repo-types'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import type { Worktree } from '../worktree/types'
import { PINNED_GROUP_KEY, getViewSectionKey } from './group-keys'
import { addHostSectionRows, type HostSectionOption } from './host-section-rows'
import type { PinnedWorktreeDisplayPolicy, Row, WorktreeGroupBy } from './row-types'
import { planSidebarRows } from './sidebar-row-plan'
import type { SidebarViewSection } from './view-section-rows'

const REPOS: Repo[] = [
  { id: 'api', path: '/api', displayName: 'api', badgeColor: '', addedAt: 0 },
  {
    id: 'web',
    path: '/web',
    displayName: 'web',
    badgeColor: '',
    addedAt: 0,
    executionHostId: 'ssh:box'
  }
]

const GROUP: ProjectGroup = {
  id: 'docs',
  name: 'Docs',
  parentPath: '/docs',
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}

const FOLDER: FolderWorkspace = {
  id: 'fw',
  projectGroupId: 'docs',
  name: 'Docs folder',
  folderPath: '/docs/folder',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
}

function worktree(id: string, repoId: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId,
    path: `/${repoId}/${id}`,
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
    ...overrides
  }
}

const fix = worktree('fix', 'api')
const docs = worktree('docs', 'api')
const remote = worktree('remote', 'web', { hostId: 'ssh:box' })

function section(
  viewId: string,
  members: readonly (Worktree | FolderWorkspace)[],
  problem: SidebarViewSection['problem'] = null
): SidebarViewSection {
  return {
    viewId,
    label: viewId,
    problem,
    memberIdentities: new Set(
      members.map((member) =>
        'folderPath' in member
          ? getFolderWorkspaceHostIdentity(member)
          : getWorktreeHostIdentity(member)
      )
    )
  }
}

function plan(args: {
  worktrees: readonly Worktree[]
  viewSections?: readonly SidebarViewSection[]
  groupBy?: WorktreeGroupBy
  folderWorkspaces?: readonly FolderWorkspace[]
  pinnedDisplayPolicy?: PinnedWorktreeDisplayPolicy
}) {
  return planSidebarRows({
    groupBy: args.groupBy ?? 'repo',
    worktrees: [...args.worktrees],
    repoMap: new Map(REPOS.map((repo) => [repo.id, repo])),
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById: {},
    worktreeMap: new Map(args.worktrees.map((row) => [row.id, row])),
    nestLineage: false,
    projectGroups: args.folderWorkspaces ? [GROUP] : [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: args.folderWorkspaces ?? [],
    defaultHostId: 'local',
    pinnedDisplayPolicy: args.pinnedDisplayPolicy ?? 'single-location',
    filterRepoIds: [],
    viewSections: args.viewSections
  })
}

function outline(rows: readonly Row[]): string[] {
  return rows.map((row) => {
    switch (row.type) {
      case 'header':
        return `# ${row.key} ${row.count}`
      case 'item':
        return row.worktree.id
      case 'folder-workspace':
        return `folder ${row.folderWorkspace.id}`
      default:
        return row.type
    }
  })
}

const URGENT = getViewSectionKey('urgent')
const RELEASE = getViewSectionKey('release')

const HOST_OPTIONS: HostSectionOption[] = [
  { id: 'local', kind: 'local', label: 'Mac', detail: '', health: 'local' },
  { id: 'ssh:box', kind: 'ssh', label: 'Box', detail: '', health: 'available' }
]

function hostOutline(rows: readonly Row[]): string[] {
  return addHostSectionRows({
    rows,
    hostOptions: HOST_OPTIONS,
    workspaceHostScope: 'all',
    visibleWorkspaceHostIds: ['local', 'ssh:box'],
    defaultHostId: 'local',
    localHostLabel: 'Mac',
    preferProjectGrouping: true
  }).map((row) =>
    row.type === 'host-header' ? `host ${row.hostId} ${row.count}` : outline([row])[0]
  )
}

describe('saved-view sections', () => {
  it('lists a workspace in every section it matches, above groups that stay as they were', () => {
    const args = { worktrees: [docs, fix, remote], folderWorkspaces: [FOLDER] }
    const manual = plan(args).render(new Set())
    const viewSections = [section('urgent', [remote, FOLDER, fix]), section('release', [fix])]

    const rows = plan({ ...args, viewSections }).render(new Set())

    expect(outline(rows).slice(0, 6)).toEqual([
      `# ${URGENT} 3`,
      'fix',
      'remote',
      'folder fw',
      `# ${RELEASE} 1`,
      'fix'
    ])
    expect(rows.slice(6)).toEqual(manual)
  })

  it('gives every copy its own row key and keeps the manual place as the one to reveal', () => {
    const planned = plan({
      worktrees: [fix],
      folderWorkspaces: [FOLDER],
      viewSections: [section('urgent', [fix, FOLDER])]
    })
    const keys = planned
      .render(new Set())
      .flatMap((row) =>
        row.type === 'item' ? [row.rowKey] : row.type === 'folder-workspace' ? [row.key] : []
      )

    expect(keys).toHaveLength(4)
    expect(new Set(keys).size).toBe(4)
    expect(
      planned.occurrencePlan.preferredByIdentity.get(getWorktreeHostIdentity(fix))?.sectionKey
    ).toBe('repo:api')
  })

  it('reveals a pinned workspace in Pinned, not in the section that also lists it', () => {
    const pinned = worktree('pinned', 'api', { isPinned: true })
    const planned = plan({ worktrees: [pinned], viewSections: [section('urgent', [pinned])] })

    expect(outline(planned.render(new Set()))).toEqual([
      `# ${PINNED_GROUP_KEY} 1`,
      'pinned',
      `# ${URGENT} 1`,
      'pinned'
    ])
    expect(
      planned.occurrencePlan.preferredByIdentity.get(getWorktreeHostIdentity(pinned))?.sectionKey
    ).toBe(PINNED_GROUP_KEY)
  })

  it('matches by host, so a same-id workspace on another host stays out', () => {
    const local = worktree('same', 'api')
    const twin = worktree('same', 'web', { hostId: 'ssh:box' })
    const rows = plan({
      worktrees: [local, twin],
      viewSections: [section('urgent', [twin])]
    }).render(new Set())

    const copies = rows.flatMap((row) =>
      row.type === 'item' && row.sectionKey === URGENT ? [row.worktree.hostId] : []
    )
    expect(copies).toEqual(['ssh:box'])
  })

  it('never lists a match the list itself hides', () => {
    const rows = plan({ worktrees: [docs], viewSections: [section('urgent', [fix])] }).render(
      new Set()
    )
    expect(outline(rows)).toEqual([`# ${URGENT} 0`, '# repo:api 1', 'docs'])
  })

  it('keeps the header of an empty section and says what is wrong with it', () => {
    const [header] = plan({
      worktrees: [docs],
      viewSections: [section('urgent', [], { kind: 'view-deleted' })]
    }).render(new Set())

    expect(header).toMatchObject({
      key: URGENT,
      count: 0,
      viewSection: { viewId: 'urgent', problem: { kind: 'view-deleted' } }
    })
  })

  it('adds nothing to an empty list, so its empty state still shows', () => {
    expect(
      plan({ worktrees: [], viewSections: [section('urgent', [])], groupBy: 'none' }).render(
        new Set()
      )
    ).toEqual([])
  })

  it('collapses one section and leaves the manual copy showing', () => {
    const rows = plan({ worktrees: [fix], viewSections: [section('urgent', [fix])] }).render(
      new Set([URGENT])
    )
    expect(outline(rows)).toEqual([`# ${URGENT} 1`, '# repo:api 1', 'fix'])
  })

  it('splits a section by host without counting its copies twice', () => {
    const rows = plan({
      worktrees: [fix, docs, remote],
      viewSections: [section('urgent', [fix, remote])]
    }).render(new Set())

    expect(hostOutline(rows)).toEqual([
      'host local 2',
      `# ${URGENT} 1`,
      'fix',
      '# repo:api 2',
      'fix',
      'docs',
      'host ssh:box 1',
      `# ${URGENT} 1`,
      'remote',
      '# repo:web 1',
      'remote'
    ])
  })

  it('shows an empty section once above the hosts, and a collapsed one under each host it matches', () => {
    const rows = plan({
      worktrees: [docs, remote],
      viewSections: [section('urgent', [remote]), section('release', [])]
    }).render(new Set([URGENT]))

    expect(hostOutline(rows)).toEqual([
      `# ${RELEASE} 0`,
      'host local 1',
      '# repo:api 1',
      'docs',
      'host ssh:box 1',
      `# ${URGENT} 1`,
      '# repo:web 1',
      'remote'
    ])
  })
})
