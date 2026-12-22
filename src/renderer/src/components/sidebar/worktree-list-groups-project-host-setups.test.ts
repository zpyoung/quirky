import { describe, expect, it } from 'vitest'
import { projectHostSetupProjectionFromRepos } from '../../../../shared/project-host-setup-projection'
import type { ProjectGroupingModel } from '../../../../shared/project-section-grouping'
import type { Project, ProjectHostSetup } from '../../../../shared/project-types'
import type { Repo } from '../../../../shared/repo-types'
import { getGroupKeyForWorktree } from '../../../../shared/sidebar-list/worktree-group-keys'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  buildSidebarRows,
  headerKeys,
  headerRows,
  LOCAL_HOST_LABEL,
  makeDetectedWorktree,
  project,
  projectHostSetups,
  remoteRepo,
  remoteWorktree,
  repo,
  worktree
} from './worktree-list-groups-test-fixtures'

const PROJECT_KEY = 'project:github:stablyai/orca'
const localSetup = projectHostSetups[0]!
const sshSetup = projectHostSetups[1]!

function setupFor(owner: Repo, overrides: Partial<ProjectHostSetup> = {}): ProjectHostSetup {
  return {
    ...localSetup,
    id: owner.id,
    repoId: owner.id,
    path: owner.path,
    displayName: owner.displayName,
    ...overrides
  }
}

function localCheckout(id: string, displayName: string): Repo {
  return { ...repo, id, path: `/tmp/${displayName}`, displayName }
}

function worktreeOf(owner: Repo, id: string, path = `${owner.path}-feature`): Worktree {
  return { ...worktree, id, repoId: owner.id, path }
}

function groupingOf(
  members: readonly Repo[],
  projectHostSetups: ProjectHostSetup[]
): ProjectGroupingModel {
  return {
    projects: [{ ...project, sourceRepoIds: members.map((entry) => entry.id) }],
    projectHostSetups
  }
}

function sampleApp(id: string, overrides: Partial<Repo>, remoteUrl: string): Repo {
  return {
    ...repo,
    id,
    displayName: 'sample-app',
    gitRemoteIdentity: {
      canonicalKey: 'git.company.test/team/sample-app',
      remoteName: 'origin',
      remoteUrl
    },
    ...overrides
  }
}

function projectedGrouping(members: Repo[]): ProjectGroupingModel {
  const projection = projectHostSetupProjectionFromRepos(members)
  return { projects: projection.projects, projectHostSetups: projection.setups }
}

describe('buildRows project headers across host setups', () => {
  const localRepoB = localCheckout('repo-local-b', 'quirky-b')
  const localWorktreeB = worktreeOf(localRepoB, 'wt-local-b')
  const runtimeRepoB = localCheckout('repo-runtime-b', 'quirky-runtime-b')
  const runtimeWorktreeB = worktreeOf(runtimeRepoB, 'wt-runtime-b')
  // A recipe-created ephemeral copy shares the project's remote identity but must not split the
  // user's real checkout into two headers (#6320 / #5374).
  const runtimeSetupB = setupFor(runtimeRepoB, { setupMethod: 'provisioned' })

  it('groups multiple host setups for the same project under one project header', () => {
    const rows = buildSidebarRows('repo', [worktree, remoteWorktree], {
      repos: [repo, remoteRepo],
      grouping: { projects: [project], projectHostSetups }
    })

    expect(rows).toMatchObject([
      { type: 'header', key: PROJECT_KEY, label: 'Quirky', count: 2 },
      { type: 'item', worktree: { id: worktree.id }, hostContextLabel: LOCAL_HOST_LABEL },
      { type: 'item', worktree: { id: remoteWorktree.id }, hostContextLabel: 'gpu-vm' }
    ])
  })

  it('keeps the cross-host project header label when another project section renders', () => {
    // Why: the project header must read the project's own display name, not the
    // anchor checkout's repo name, however many sections are visible — toggling
    // "Hide sleeping workspaces" must not rename a project (#16127).
    const otherRepo = localCheckout('repo-other', 'design-assets')
    const headers = (extraRepos: Repo[]) =>
      headerRows(
        buildSidebarRows(
          'repo',
          [worktree, remoteWorktree, ...extraRepos.map((entry) => worktreeOf(entry, 'wt-other'))],
          {
            repos: [repo, remoteRepo, ...extraRepos],
            grouping: { projects: [project], projectHostSetups }
          }
        )
      )

    expect(headers([])).toMatchObject([{ key: PROJECT_KEY, label: 'Quirky' }])
    expect(headers([otherRepo])).toMatchObject([
      { key: PROJECT_KEY, label: 'Quirky' },
      { key: 'repo:repo-other', label: 'design-assets' }
    ])
  })

  it('renders same-project records with git remote identity as one mixed-host project header', () => {
    const localRepo = sampleApp(
      'local-sample-app',
      { path: '/Users/alice/work/sample-app' },
      'git@git.company.test:team/sample-app.git'
    )
    const sshRepo = sampleApp(
      'ssh-sample-app',
      { path: '/home/alice/src/sample-app', connectionId: 'build server' },
      'https://git.company.test/team/sample-app.git'
    )
    const runtimeRepo = sampleApp(
      'runtime-sample-app',
      { path: '/workspace/sample-app', executionHostId: 'runtime:dev-container' },
      'ssh://git@git.company.test/team/sample-app.git'
    )
    const members = [localRepo, sshRepo, runtimeRepo]

    const rows = buildSidebarRows(
      'repo',
      members.map((owner) => worktreeOf(owner, `wt-${owner.id}`)),
      { repos: members, grouping: projectedGrouping(members) }
    )

    expect(rows).toMatchObject([
      {
        type: 'header',
        key: 'project:git:git.company.test/team/sample-app',
        label: 'sample-app',
        count: 3
      },
      { type: 'item', worktree: { id: 'wt-local-sample-app' }, hostContextLabel: LOCAL_HOST_LABEL },
      { type: 'item', worktree: { id: 'wt-ssh-sample-app' }, hostContextLabel: 'build server' },
      { type: 'item', worktree: { id: 'wt-runtime-sample-app' }, hostContextLabel: 'dev-container' }
    ])
  })

  it('keeps mixed-host project item order while inserting inbox rows before worktrees', () => {
    const remoteUrl = 'https://git.company.test/team/sample-app.git'
    const localRepo = sampleApp('local-sample-app', {}, remoteUrl)
    const sshRepo = sampleApp(
      'ssh-sample-app',
      { path: '/home/alice/src/sample-app', connectionId: 'build server' },
      remoteUrl
    )

    const rows = buildSidebarRows(
      'repo',
      [
        worktreeOf(localRepo, 'wt-local-first'),
        worktreeOf(sshRepo, 'wt-ssh'),
        worktreeOf(localRepo, 'wt-local-second')
      ],
      {
        repos: [localRepo, sshRepo],
        inbox: [
          [localRepo, [makeDetectedWorktree({ id: 'local-inbox' })]],
          [sshRepo, [makeDetectedWorktree({ id: 'ssh-inbox' })]]
        ],
        grouping: projectedGrouping([localRepo, sshRepo])
      }
    )

    expect(rows).toMatchObject([
      { type: 'header' },
      { type: 'new-external-worktrees-inbox', repo: { id: localRepo.id } },
      { type: 'new-external-worktrees-inbox', repo: { id: sshRepo.id } },
      { type: 'item', worktree: { id: 'wt-local-first' } },
      { type: 'item', worktree: { id: 'wt-ssh' } },
      { type: 'item', worktree: { id: 'wt-local-second' } }
    ])
  })

  it('orders project identity headers by the manual repo order anchor', () => {
    const analyticsProject: Project = {
      ...project,
      id: 'github:stablyai/analytics',
      displayName: 'Analytics',
      sourceRepoIds: ['repo-analytics']
    }
    const analyticsRepo: Repo = {
      ...localCheckout('repo-analytics', 'analytics'),
      upstream: { owner: 'stablyai', repo: 'analytics' }
    }

    const headers = headerRows(
      buildSidebarRows(
        'repo',
        [worktree, worktreeOf(analyticsRepo, 'wt-analytics'), remoteWorktree],
        {
          repos: [repo, remoteRepo, analyticsRepo],
          repoOrder: [repo.id, remoteRepo.id, analyticsRepo.id],
          projectOrderBy: 'manual',
          grouping: {
            projects: [project, analyticsProject],
            projectHostSetups: [
              ...projectHostSetups,
              setupFor(analyticsRepo, { projectId: analyticsProject.id })
            ]
          }
        }
      )
    )

    expect(headers.map((row) => row.key)).toEqual([
      PROJECT_KEY,
      'project:github:stablyai/analytics'
    ])
    expect(headers[0]).toMatchObject({
      key: PROJECT_KEY,
      repo: { id: repo.id, badgeColor: repo.badgeColor }
    })
  })

  it('splits same-host checkouts of one project into separate per-setup groups', () => {
    const repoB = localCheckout('repo-2', 'quirky-2')

    const headers = headerRows(
      buildSidebarRows('repo', [worktree, worktreeOf(repoB, 'wt-2')], {
        repos: [repo, repoB],
        grouping: groupingOf([repo, repoB], [localSetup, setupFor(repoB)])
      })
    )

    expect(headers).toHaveLength(2)
    expect(headers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: `${PROJECT_KEY}::setup:repo-1`, label: 'quirky' }),
        expect.objectContaining({ key: `${PROJECT_KEY}::setup:repo-2`, label: 'quirky-2' })
      ])
    )
  })

  it('splits only the surface with duplicate checkouts', () => {
    const rows = buildSidebarRows('repo', [worktree, localWorktreeB, remoteWorktree], {
      repos: [repo, localRepoB, remoteRepo],
      grouping: groupingOf(
        [repo, localRepoB, remoteRepo],
        [localSetup, setupFor(localRepoB), sshSetup]
      )
    })

    expect(headerKeys(rows)).toEqual([
      `${PROJECT_KEY}::setup:repo-1`,
      `${PROJECT_KEY}::setup:repo-local-b`,
      PROJECT_KEY
    ])
  })

  it('counts projection twins for one directory as one checkout', () => {
    const runtimeHostId = 'runtime:m2-air'
    const runtimeRepo: Repo = {
      ...remoteRepo,
      id: 'repo-runtime',
      path: '/home/alice/quirky-runtime',
      connectionId: undefined,
      executionHostId: runtimeHostId
    }
    const derivedSetup: ProjectHostSetup = {
      ...sshSetup,
      hostId: runtimeHostId,
      connectionId: 'intel mac',
      executionHostId: runtimeHostId
    }
    const grouping = groupingOf(
      [remoteRepo, runtimeRepo],
      [
        {
          ...sshSetup,
          id: runtimeRepo.id,
          repoId: runtimeRepo.id,
          path: runtimeRepo.path,
          hostId: runtimeHostId,
          executionHostId: runtimeHostId
        },
        derivedSetup,
        {
          ...derivedSetup,
          id: 'setup-authoritative',
          path: `${derivedSetup.path}/`,
          connectionId: null,
          executionHostId: 'ssh:intel%20mac'
        }
      ]
    )
    const keyOf = (target: Worktree, owner: Repo) =>
      getGroupKeyForWorktree(
        'repo',
        target,
        new Map([[owner.id, owner]]),
        null,
        undefined,
        grouping
      )

    expect([
      keyOf(remoteWorktree, remoteRepo),
      keyOf(worktreeOf(runtimeRepo, 'wt-runtime'), runtimeRepo)
    ]).toEqual([PROJECT_KEY, PROJECT_KEY])
  })

  it('keeps Git hosts grouped when folder setups share the project identity', () => {
    const windowsHostId = 'runtime:windows-server'
    const windowsRepo: Repo = {
      ...repo,
      id: 'repo-windows',
      path: 'C:\\Users\\neil\\quirky\\quirky',
      executionHostId: windowsHostId
    }
    const folderRepo = (id: string, name: string): Repo => ({
      ...localCheckout(id, name),
      kind: 'folder'
    })
    const folderRepoA = folderRepo('folder-qa-a', 'pr11751-folder-qa')
    const folderRepoB = folderRepo('folder-qa-b', 'pr11767-runtime-folder')
    const repos = [repo, remoteRepo, windowsRepo, folderRepoA, folderRepoB]
    const grouping = groupingOf(repos, [
      localSetup,
      { ...localSetup, id: 'projection-twin' },
      sshSetup,
      setupFor(windowsRepo, { hostId: windowsHostId, executionHostId: windowsHostId }),
      setupFor(folderRepoA, { kind: 'folder' }),
      setupFor(folderRepoB, { kind: 'folder' })
    ])

    const groupKeys = repos.map((entry) =>
      getGroupKeyForWorktree(
        'repo',
        worktreeOf(entry, `wt-${entry.id}`, entry.path),
        new Map([[entry.id, entry]]),
        null,
        undefined,
        grouping
      )
    )

    expect(new Set(groupKeys)).toEqual(new Set([PROJECT_KEY]))
  })

  it('keeps a provisioned runtime copy under the project header alongside a same-host checkout', () => {
    const headers = headerRows(
      buildSidebarRows('repo', [worktree, runtimeWorktreeB], {
        repos: [repo, runtimeRepoB],
        grouping: groupingOf([repo, runtimeRepoB], [localSetup, runtimeSetupB])
      })
    )

    expect(headers).toHaveLength(1)
    expect(headers[0]).toMatchObject({ key: PROJECT_KEY, label: 'Quirky', count: 2 })
  })

  it('splits duplicate user checkouts while a provisioned copy nests, on one host', () => {
    // Why: guards the intersection of #5374 (real same-host checkouts split) and
    // #6320 (provisioned copies nest), all on one host surface at once.
    const members = [repo, localRepoB, runtimeRepoB]
    const headers = headerRows(
      buildSidebarRows('repo', [worktree, localWorktreeB, runtimeWorktreeB], {
        repos: members,
        grouping: groupingOf(members, [localSetup, setupFor(localRepoB), runtimeSetupB])
      })
    )

    expect(headers.map((row) => row.key).sort()).toEqual([
      PROJECT_KEY,
      `${PROJECT_KEY}::setup:repo-1`,
      `${PROJECT_KEY}::setup:repo-local-b`
    ])
    // The provisioned copy nests under the plain project key with only its own
    // worktree; it never gets a path-scoped `::setup:` header like the real
    // checkouts do, and that header keeps the project's own display name.
    expect(headers.some((row) => row.key === `${PROJECT_KEY}::setup:repo-runtime-b`)).toBe(false)
    expect(headers.find((row) => row.key === PROJECT_KEY)).toMatchObject({
      label: 'Quirky',
      count: 1
    })
  })
})

// Every tracked repo is projected into a project, so `project:` headers, not just `repo:` ones,
// are where identical display names collide; keeping the project's own label (#16127) must not
// turn path disambiguation off.
describe('sidebar section headers with colliding display names', () => {
  const workRepo: Repo = { ...repo, id: 'repo-work', path: '/work/api', displayName: 'api' }
  const ossRepo: Repo = { ...repo, id: 'repo-oss', path: '/oss/api', displayName: 'api' }
  const tracked = [
    { owner: workRepo, projectId: 'github:acme/api' },
    { owner: ossRepo, projectId: 'gitlab:me/api' }
  ]

  function headers(repos: Repo[], projected: typeof tracked) {
    return headerRows(
      buildSidebarRows(
        'repo',
        repos.map((entry) => ({ ...worktree, id: `wt-${entry.id}`, repoId: entry.id })),
        {
          repos,
          grouping: {
            projects: projected.map(({ owner, projectId }) => ({
              ...project,
              id: projectId,
              displayName: 'api',
              sourceRepoIds: [owner.id]
            })),
            projectHostSetups: projected.map(({ owner, projectId }) =>
              setupFor(owner, { projectId })
            )
          }
        }
      )
    )
  }

  it('path-disambiguates two project headers that share a display name', () => {
    expect(headers([workRepo, ossRepo], tracked)).toMatchObject([
      { key: 'project:github:acme/api', label: 'work/api' },
      { key: 'project:gitlab:me/api', label: 'oss/api' }
    ])
  })

  it('leaves a lone project header un-suffixed', () => {
    expect(headers([workRepo], tracked.slice(0, 1))).toMatchObject([
      { key: 'project:github:acme/api', label: 'api' }
    ])
  })

  it('path-disambiguates untracked repo headers that share a display name', () => {
    expect(headers([workRepo, ossRepo], [])).toMatchObject([
      { key: 'repo:repo-work', label: 'work/api' },
      { key: 'repo:repo-oss', label: 'oss/api' }
    ])
  })
})
