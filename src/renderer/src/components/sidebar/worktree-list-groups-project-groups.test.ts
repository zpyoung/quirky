import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import type { ProjectGroup } from '../../../../shared/project-group-types'
import type { Repo } from '../../../../shared/repo-types'
import { getProjectGroupOccurrencePaths } from '../../../../shared/sidebar-list/project-group-sections'
import { getGroupKeysForWorktree } from '../../../../shared/sidebar-list/worktree-group-keys'
import type { Worktree } from '../../../../shared/worktree/types'
import { getRenderRowKey } from './worktree-list/listing/render-row'
import { getSidebarRowRevealAncestorKeys } from './worktree-list/navigation/reveal-ancestors'
import {
  buildSidebarRows,
  headerKeys,
  headerRows,
  itemRows,
  makeFolderWorkspace,
  makeProjectGroup,
  repo,
  repoMap,
  worktree
} from './worktree-list-groups-test-fixtures'

const manualGroup = makeProjectGroup({ parentPath: null, createdFrom: 'manual' })
const platform = makeProjectGroup()

function headerDepths(rows: ReturnType<typeof buildSidebarRows>): (number | undefined)[] {
  return headerRows(rows).map((row) => row.projectGroupDepth)
}

describe('project groups', () => {
  it('keeps empty project groups visible in project grouping mode', () => {
    const rows = buildSidebarRows('repo', [], { repos: [], projectGroups: [manualGroup] })

    expect(rows).toEqual([
      expect.objectContaining({
        type: 'header',
        key: 'project-group:group-1',
        label: 'Platform',
        projectGroup: manualGroup
      })
    ])
  })

  it('renders grouped repos before their visible worktrees are loaded', () => {
    const groupedRepo: Repo = { ...repo, projectGroupId: platform.id }

    const rows = buildSidebarRows('repo', [], {
      repos: [groupedRepo],
      projectGroups: [platform],
      placeholderRepoIds: [groupedRepo.id]
    })

    expect(rows[0]).toMatchObject({ type: 'header', key: 'project-group:group-1' })
    expect(rows[1]).toMatchObject({ type: 'header', key: 'repo:repo-1', projectGroupDepth: 1 })
  })

  it('does not resurrect filtered repos as empty Project Group headers', () => {
    const rows = buildSidebarRows('repo', [], {
      repos: [{ ...repo, projectGroupId: platform.id }],
      projectGroups: [platform]
    })

    expect(headerKeys(rows)).toEqual(['project-group:group-1'])
    expect(rows[0]).toMatchObject({ label: 'Platform' })
  })

  it('keeps sleep-filtered Project Group members as empty project headers', () => {
    // Why: #8865 — Hide sleeping removes workspace cards; membership placeholders
    // must still project the grouped project header so the group count stays honest.
    const sleepingRepo: Repo = {
      ...repo,
      id: 'repo-sleeping',
      displayName: 'sleeping-project',
      projectGroupId: platform.id
    }
    const awakeRepo: Repo = {
      ...repo,
      id: 'repo-awake',
      displayName: 'awake-project',
      projectGroupId: platform.id
    }

    const rows = buildSidebarRows(
      'repo',
      [{ ...worktree, id: 'wt-awake', repoId: awakeRepo.id, path: '/tmp/awake' }],
      {
        repos: [sleepingRepo, awakeRepo],
        projectGroups: [platform],
        placeholderRepoIds: [sleepingRepo.id]
      }
    )

    expect(rows[0]).toMatchObject({ type: 'header', key: 'project-group:group-1', count: 2 })
    // Why: empty/placeholder projects sort after projects with visible activity.
    expect(headerKeys(rows)).toEqual([
      'project-group:group-1',
      `repo:${awakeRepo.id}`,
      `repo:${sleepingRepo.id}`
    ])
  })

  it.each([
    ['ungrouped repos', repo],
    ['repos whose Project Group metadata is missing', { ...repo, projectGroupId: 'missing-group' }]
  ])('renders %s as top-level repo rows when Project Groups exist', (_label, topLevel) => {
    const rows = buildSidebarRows('repo', [worktree], {
      repos: [topLevel],
      repoOrder: [topLevel.id],
      projectGroups: [platform]
    })

    expect(headerKeys(rows)).toEqual(['project-group:group-1', 'repo:repo-1'])
    expect(headerRows(rows)[1]).toMatchObject({ projectGroupDepth: 0 })
  })

  it('does not render collapsed child-group repos as missing metadata fallbacks', () => {
    const parentGroup = makeProjectGroup({ id: 'parent-group' })
    const childGroup = makeProjectGroup({
      id: 'child-group',
      name: 'Services',
      parentPath: '/platform/services',
      parentGroupId: parentGroup.id
    })

    const rows = buildSidebarRows('repo', [worktree], {
      repos: [{ ...repo, projectGroupId: childGroup.id }],
      collapsed: ['project-group:parent-group'],
      repoOrder: [repo.id],
      projectGroups: [parentGroup, childGroup]
    })

    expect(headerKeys(rows)).toEqual(['project-group:parent-group'])
  })

  it.each([
    ['disambiguates duplicate top-level repo basenames without renaming repos', undefined],
    ['disambiguates duplicate repo basenames inside each Project Group scope', platform.id]
  ])('%s', (_title, projectGroupId) => {
    const member = (id: string, path: string, displayName: string, order: number): Repo => ({
      ...repo,
      id,
      path,
      displayName,
      ...(projectGroupId ? { projectGroupId, projectGroupOrder: order } : {})
    })
    const repos = [
      member('repo-payments-api', '/workspace/platform/payments/api', 'api', 0),
      member('repo-billing-api', '/workspace/platform/billing/api', 'api', 1),
      member('repo-web', '/workspace/platform/web', 'web', 2)
    ]

    const rows = buildSidebarRows(
      'repo',
      repos.map((entry) => ({ ...worktree, id: `wt-${entry.id}`, repoId: entry.id })),
      { repos, repoOrder: repos.map((entry) => entry.id), projectGroups: [platform] }
    )

    expect(headerRows(rows).map((row) => row.label)).toEqual([
      'Platform',
      'payments/api',
      'billing/api',
      'web'
    ])
    expect(repos.map((entry) => entry.displayName)).toEqual(['api', 'api', 'web'])
  })
})

describe('nested project groups', () => {
  const root = makeProjectGroup({ id: 'group-root', name: 'Services', parentPath: '/monorepo' })
  const nested = makeProjectGroup({
    id: 'group-shared',
    name: 'packages/shared',
    parentPath: '/monorepo/packages/shared',
    parentGroupId: root.id,
    tabOrder: 1
  })

  it('renders nested Project Groups before repos assigned to their leaf group', () => {
    const groupedRepo: Repo = {
      ...repo,
      id: 'repo-payments-api',
      displayName: 'api',
      projectGroupId: nested.id,
      projectGroupOrder: 0
    }

    const rows = buildSidebarRows(
      'repo',
      [{ ...worktree, id: 'wt-payments-api', repoId: groupedRepo.id }],
      { repos: [groupedRepo], repoOrder: [groupedRepo.id], projectGroups: [root, nested] }
    )

    expect(headerKeys(rows)).toEqual([
      'project-group:group-root',
      'project-group:group-shared',
      'repo:repo-payments-api'
    ])
    expect(headerDepths(rows)).toEqual([0, 1, 2])
    expect(itemRows(rows)[0]).toMatchObject({ type: 'item', groupDepth: 2 })
  })

  it('renders folder workspaces under their owning folder-backed Project Group', () => {
    const rows = buildSidebarRows('repo', [], {
      repos: [],
      projectGroups: [root],
      folderWorkspaces: [makeFolderWorkspace()]
    })

    expect(rows).toMatchObject([
      { type: 'header', key: 'project-group:group-root', count: 1 },
      {
        type: 'folder-workspace',
        folderWorkspace: { id: 'folder-workspace-1' },
        projectGroup: { id: 'group-root' },
        groupDepth: 1
      }
    ])
  })

  it('preserves nested Project Group depth for folder workspace rows', () => {
    const rows = buildSidebarRows('repo', [], {
      repos: [],
      projectGroups: [root, nested],
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'folder-workspace-nested',
          projectGroupId: nested.id,
          folderPath: '/monorepo/packages/shared'
        })
      ]
    })

    expect(rows).toMatchObject([
      { type: 'header', key: 'project-group:group-root', projectGroupDepth: 0 },
      { type: 'header', key: 'project-group:group-shared', projectGroupDepth: 1 },
      {
        type: 'folder-workspace',
        folderWorkspace: { id: 'folder-workspace-nested' },
        groupDepth: 2
      }
    ])
    // The parent's count includes its subtree's folder workspaces.
    expect(headerRows(rows).map((row) => row.count)).toEqual([1, 1])
  })

  it('does not render folder workspaces under non-folder Project Groups', () => {
    const rows = buildSidebarRows('repo', [], {
      repos: [],
      projectGroups: [manualGroup],
      folderWorkspaces: [makeFolderWorkspace({ projectGroupId: manualGroup.id })]
    })

    expect(rows).toMatchObject([{ type: 'header', key: 'project-group:group-1', count: 0 }])
    expect(rows.some((row) => row.type === 'folder-workspace')).toBe(false)
  })

  it('renders imported repos under nested Project Groups before worktree rows load', () => {
    const platformGroup = makeProjectGroup({
      id: 'group-platform',
      parentGroupId: root.id,
      tabOrder: 1
    })
    const servicesGroup = makeProjectGroup({
      id: 'group-services',
      parentGroupId: platformGroup.id,
      tabOrder: 2
    })
    const services = ['service-a', 'service-b'].map((name, index): Repo => ({
      ...repo,
      id: `repo-${name}`,
      displayName: name,
      projectGroupId: servicesGroup.id,
      projectGroupOrder: index
    }))
    const ids = services.map((entry) => entry.id)

    const rows = buildSidebarRows('repo', [], {
      repos: services,
      repoOrder: ids,
      projectGroups: [root, platformGroup, servicesGroup],
      placeholderRepoIds: ids
    })

    expect(headerKeys(rows)).toEqual([
      'project-group:group-root',
      'project-group:group-platform',
      'project-group:group-services',
      'repo:repo-service-a',
      'repo:repo-service-b'
    ])
    expect(headerDepths(rows)).toEqual([0, 1, 2, 3, 3])
  })

  it.each([
    [
      'both parent Project Group and repo keys for grouped repo reveals',
      { ...repo, projectGroupId: 'group-1' },
      ['project-group:group-1', 'repo:repo-1']
    ],
    [
      'only the repo key for missing Project Group metadata reveals',
      { ...repo, projectGroupId: 'missing-group' },
      ['repo:repo-1']
    ]
  ])('returns %s', (_label, groupedRepo, keys) => {
    expect(
      getGroupKeysForWorktree(
        'repo',
        worktree,
        new Map([[groupedRepo.id, groupedRepo]]),
        null,
        undefined,
        [platform]
      )
    ).toEqual(keys)
  })

  it('returns only the repo key for ungrouped repo reveals', () => {
    expect(getGroupKeysForWorktree('repo', worktree, repoMap, null)).toEqual(['repo:repo-1'])
  })
})

// #30045: moving a project to a managed server copies its project group there under the same id,
// and the desktop keeps its own copy. The sidebar must still draw that group once.
describe('a project group both hosts publish under one id', () => {
  const REMOTE_HOST: ExecutionHostId = 'runtime:env-b'

  function group(executionHostId: ExecutionHostId, overrides: Partial<ProjectGroup> = {}) {
    return makeProjectGroup({
      id: 'group-shared',
      parentPath: null,
      createdFrom: 'manual',
      executionHostId,
      ...overrides
    })
  }

  const worktrees: Worktree[] = [
    { ...worktree, id: 'wt-local', hostId: 'local' },
    { ...worktree, id: 'wt-remote', hostId: REMOTE_HOST }
  ]

  function rowsFor(projectGroups: readonly ProjectGroup[], collapsed: string[] = []) {
    return buildSidebarRows('repo', worktrees, {
      repos: [{ ...repo, projectGroupId: 'group-shared' }],
      collapsed,
      projectGroups
    })
  }

  it('draws one header holding the project, not a second empty one', () => {
    const rows = rowsFor([group('local'), group(REMOTE_HOST, { name: 'Renamed on server' })])

    const groupHeaders = headerRows(rows).filter((row) => row.projectGroup)
    expect(groupHeaders).toHaveLength(1)
    // The same copy every id-keyed lookup (and Cmd+J) resolves to.
    expect(groupHeaders[0]).toMatchObject({
      key: 'project-group:group-shared',
      label: 'Renamed on server',
      count: 1
    })
    expect(itemRows(rows)).toHaveLength(2)
  })

  it('gives every rendered row a distinct key', () => {
    const keys = rowsFor([group('local'), group(REMOTE_HOST)]).map(getRenderRowKey)

    expect(new Set(keys).size).toBe(keys.length)
  })

  it('keeps a same-id child group nested once under its parent', () => {
    const parent = (hostId: ExecutionHostId) => group(hostId, { id: 'parent', name: 'Parent' })
    const child = (hostId: ExecutionHostId) => group(hostId, { parentGroupId: 'parent' })

    const rows = rowsFor([parent('local'), child('local'), parent(REMOTE_HOST), child(REMOTE_HOST)])

    expect(
      headerRows(rows).flatMap((row) =>
        row.projectGroup ? [[row.key, row.projectGroupDepth]] : []
      )
    ).toEqual([
      ['project-group:parent', 0],
      ['project-group:group-shared', 1]
    ])
  })

  it('reveals the drawn copy when the copies have different parents', () => {
    const groups = [
      group('local'),
      group(REMOTE_HOST, { id: 'parent', name: 'Parent' }),
      group(REMOTE_HOST, { parentGroupId: 'parent' })
    ]

    expect(headerKeys(rowsFor(groups, ['project-group:parent']))).toEqual(['project-group:parent'])
    expect(
      getSidebarRowRevealAncestorKeys({
        rowKey: 'project-group:group-shared',
        repoMap: new Map(),
        projectGroups: groups
      })
    ).toEqual(['project-group:parent'])
    expect(getProjectGroupOccurrencePaths(groups).get('group-shared')?.parent?.key).toBe(
      'project-group:parent'
    )
  })
})
