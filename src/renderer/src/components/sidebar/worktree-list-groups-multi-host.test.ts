import { describe, expect, it } from 'vitest'
import { getExecutionHostLabel, type ExecutionHostId } from '../../../../shared/execution-host'
import { buildProjectGroupingIndex } from '../../../../shared/project-section-grouping'
import type { ProjectHostSetup } from '../../../../shared/project-types'
import type { Repo } from '../../../../shared/repo-types'
import { getNoticeHostContextLabels } from '../../../../shared/sidebar-list/host-labels'
import type { Row } from '../../../../shared/sidebar-list/row-types'
import type { DetectedWorktree, Worktree } from '../../../../shared/worktree/types'
import {
  buildSidebarRows,
  headerRows,
  itemRows,
  LOCAL_HOST_LABEL,
  project,
  projectHostSetups,
  remoteRepo,
  remoteWorktree,
  repo,
  worktree,
  type SidebarRowsOptions
} from './worktree-list-groups-test-fixtures'

// STA-4343: a repo id can be registered once per execution host, so the same checkout on the local
// and an SSH host publishes one `repoId::path` twice. Collapsing that to one row hid the other
// host's workspace, and a delete confirmed on the surviving row carried the wrong host.
describe('sidebar rows for a workspace id owned by two hosts', () => {
  const localRepo: Repo = { ...repo, id: 'repo-shared', path: '/work/quirky' }
  const localWorktree: Worktree = {
    ...worktree,
    id: 'repo-shared::/work/quirky-feature',
    repoId: 'repo-shared',
    path: '/work/quirky-feature',
    hostId: 'local',
    displayName: 'quirky-feature'
  }
  const sshWorktree: Worktree = { ...localWorktree, hostId: 'ssh:build-box' }

  // Only one repo can be keyed per id in the repo map, so the collision must be resolved from the
  // worktree rows themselves.
  const build = (worktrees: Worktree[] = [localWorktree, sshWorktree]): Row[] =>
    buildSidebarRows('repo', worktrees, { repos: [localRepo], nestLineage: true })

  it('renders one selectable row per host', () => {
    const items = itemRows(build())

    expect(items).toHaveLength(2)
    expect(items.map((row) => row.worktree.hostId)).toEqual(['local', 'ssh:build-box'])
  })

  it('gives each row its own React key so neither replaces the other', () => {
    const rowKeys = itemRows(build()).map((row) => row.rowKey)

    expect(new Set(rowKeys).size).toBe(rowKeys.length)
  })

  it('labels each row with the host it lives on', () => {
    expect(itemRows(build()).map((row) => row.hostContextLabel)).toEqual([
      getExecutionHostLabel('local'),
      getExecutionHostLabel('ssh:build-box')
    ])
  })

  it('counts the two hosts separately in the group header', () => {
    expect(headerRows(build())[0]?.count).toBe(2)
  })

  it('keeps an unpinned host row visible when its same-id peer is pinned', () => {
    const items = itemRows(build([{ ...localWorktree, isPinned: true }, sshWorktree]))

    expect(items.map((row) => row.worktree.hostId)).toEqual(['local', 'ssh:build-box'])
  })
  // The same-host duplicate this dedup was built for collapses a layer up, in the store index:
  // see worktree-host-collision-index.test.ts.
})

describe('project labels across execution hosts', () => {
  it('keeps identical local and paired project paths short while preserving host labels', () => {
    const local: Repo = {
      ...repo,
      id: 'local-app',
      path: '/home/user/projects/app',
      displayName: 'app'
    }
    const paired: Repo = { ...local, id: 'home-app', executionHostId: 'runtime:home' }

    const rows = buildSidebarRows(
      'repo',
      [
        { ...worktree, id: 'local-workspace', repoId: local.id, hostId: 'local' },
        { ...worktree, id: 'home-workspace', repoId: paired.id, hostId: 'runtime:home' }
      ],
      { repos: [local, paired] }
    )

    expect(headerRows(rows).map((row) => row.label)).toEqual(['app', 'app'])
    const items = itemRows(rows)
    expect(items.map((row) => row.worktree.hostId)).toEqual(['local', 'runtime:home'])
    expect(items[0]?.hostContextLabel).toBeTruthy()
    expect(items[1]?.hostContextLabel).toBeTruthy()
    expect(items[0]?.hostContextLabel).not.toBe(items[1]?.hostContextLabel)
  })
})

// #18472: a pinned worktree on a multi-host sidebar lost its host badge. Under the default pinned
// policy the Pinned section is its only row, so that was its only chance at host attribution.
describe('pinned rows on a multi-host sidebar', () => {
  const pinnedLocal: Worktree = { ...worktree, isPinned: true }
  const pinnedRemote: Worktree = { ...remoteWorktree, isPinned: true }
  const localOnly: Worktree = { ...worktree, id: 'wt-local-2', displayName: 'local-2' }

  function labelledItems(
    worktrees: Worktree[],
    groupBy: 'none' | 'repo' | 'workspace-status' = 'repo',
    options: SidebarRowsOptions = {}
  ): { id: string; sectionKey: string; hostContextLabel?: string }[] {
    const rows = buildSidebarRows(groupBy, worktrees, {
      repos: [repo, remoteRepo],
      hostLabels: new Map([
        ['local', LOCAL_HOST_LABEL],
        ['ssh:gpu-vm', 'gpu-vm']
      ]),
      ...options
    })
    return itemRows(rows).map((row) => ({
      id: row.worktree.id,
      sectionKey: row.sectionKey,
      hostContextLabel: row.hostContextLabel
    }))
  }

  it.each(['repo', 'workspace-status', 'none'] as const)(
    'labels a pinned remote worktree in the Pinned section (%s grouping)',
    (groupBy) => {
      const rows = labelledItems([worktree, pinnedRemote], groupBy)

      // Default policy: the pinned row is the only row for that worktree.
      expect(rows.filter((row) => row.id === pinnedRemote.id)).toEqual([
        { id: pinnedRemote.id, sectionKey: 'pinned', hostContextLabel: 'gpu-vm' }
      ])
      expect(rows.find((row) => row.id === worktree.id)?.hostContextLabel).toBe(LOCAL_HOST_LABEL)
    }
  )

  it('labels pinned rows when the only other host is itself pinned', () => {
    // Why: the natural lane holds one host here, so a map scoped to it would say
    // "not mixed" even though the sidebar shows two hosts.
    expect(labelledItems([pinnedLocal, pinnedRemote, localOnly])).toEqual([
      { id: pinnedLocal.id, sectionKey: 'pinned', hostContextLabel: LOCAL_HOST_LABEL },
      { id: pinnedRemote.id, sectionKey: 'pinned', hostContextLabel: 'gpu-vm' },
      { id: localOnly.id, sectionKey: 'repo:repo-1', hostContextLabel: LOCAL_HOST_LABEL }
    ])
  })

  it('labels both copies when pinned worktrees also show in their groups', () => {
    const rows = labelledItems([worktree, pinnedRemote], 'repo', { showPinnedInGroups: true })

    expect(rows.filter((row) => row.id === pinnedRemote.id)).toEqual([
      { id: pinnedRemote.id, sectionKey: 'pinned', hostContextLabel: 'gpu-vm' },
      { id: pinnedRemote.id, sectionKey: 'repo:repo-remote', hostContextLabel: 'gpu-vm' }
    ])
  })

  it('draws no badge on a single-host sidebar even with a pinned row', () => {
    const rows = labelledItems([pinnedLocal, localOnly])

    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.hostContextLabel).toBeUndefined()
    }
  })
})

// A project checked out on several hosts emits one discovery-notice row per checkout, and two hosts
// can share one user-facing label. So the gate counts distinct host ids, read from the unfiltered
// repo universe, or a label would appear and disappear with the sidebar's host filter.
describe('discovery notice rows on a multi-host project', () => {
  const SSH_HOST_ID: ExecutionHostId = 'ssh:openclaw-target'
  const ENV_HOST_ID: ExecutionHostId = 'runtime:openclaw-env'
  /** Both twins display the same label: the reporting account's shape. */
  const HOST_LABELS = new Map([
    ['local', 'Local Mac'],
    [SSH_HOST_ID, 'openclaw'],
    [ENV_HOST_ID, 'openclaw']
  ])
  const sshTwin: Repo = {
    ...repo,
    id: 'repo-ssh-twin',
    path: '/home/brennan/quirky',
    connectionId: 'openclaw-target'
  }
  const envTwin: Repo = {
    ...repo,
    id: 'repo-env-twin',
    path: '/home/brennan/quirky',
    connectionId: null,
    executionHostId: ENV_HOST_ID
  }

  function setupFor(target: Repo, hostId: ExecutionHostId): ProjectHostSetup {
    return {
      ...projectHostSetups[0]!,
      id: target.id,
      projectId: project.id,
      hostId,
      repoId: target.id,
      path: target.path,
      displayName: target.displayName
    }
  }

  const TWIN_GROUPING = {
    projects: [{ ...project, sourceRepoIds: [repo.id, sshTwin.id, envTwin.id] }],
    projectHostSetups: [
      projectHostSetups[0]!,
      setupFor(sshTwin, SSH_HOST_ID),
      setupFor(envTwin, ENV_HOST_ID)
    ]
  }
  const TWINS = [repo, sshTwin, envTwin]
  /** Counts differ per record — the reporting account's 61 vs 134. */
  const INBOX_COUNTS: Record<string, number> = { [sshTwin.id]: 61, [envTwin.id]: 134 }

  function detected(path: string): DetectedWorktree {
    return { path, visible: false } as DetectedWorktree
  }

  /** `eligible` is host-filtered: only these records still have notice candidates. */
  function noticeRows(eligible: readonly Repo[], options: SidebarRowsOptions = {}) {
    return buildSidebarRows('repo', [worktree], {
      repos: TWINS,
      grouping: TWIN_GROUPING,
      hostLabels: HOST_LABELS,
      inbox: eligible.map(
        (owner) =>
          [
            owner,
            Array.from({ length: INBOX_COUNTS[owner.id] ?? 1 }, (_unused, index) =>
              detected(`/inbox/${owner.id}/${index}`)
            )
          ] as const
      ),
      ...options
    }).filter((row) => row.type === 'new-external-worktrees-inbox')
  }

  function summarize(eligible: readonly Repo[], options?: SidebarRowsOptions) {
    return noticeRows(eligible, options).map((row) => ({
      repoId: row.repo.id,
      label: row.hostContextLabel,
      // Carried so the row can draw the host glyph; two hosts sharing a label differ only here.
      hostId: row.hostContextHostId,
      count: row.inboxWorktrees.length
    }))
  }

  const sshNotice = { repoId: sshTwin.id, label: 'openclaw', hostId: SSH_HOST_ID, count: 61 }
  const envNotice = { repoId: envTwin.id, label: 'openclaw', hostId: ENV_HOST_ID, count: 134 }

  it('labels both rows when two distinct hosts share one label', () => {
    // The project must hold ONLY the two same-label hosts: a third host with a different label
    // would let a label-counting gate pass.
    expect(
      summarize([sshTwin, envTwin], {
        repos: [sshTwin, envTwin],
        grouping: {
          projects: [{ ...project, sourceRepoIds: [sshTwin.id, envTwin.id] }],
          projectHostSetups: [setupFor(sshTwin, SSH_HOST_ID), setupFor(envTwin, ENV_HOST_ID)]
        }
      })
    ).toEqual([sshNotice, envNotice])
  })

  it('labels a lone eligible row on a project that spans hosts', () => {
    // Membership is per project, not per notice row.
    expect(summarize([envTwin])).toEqual([envNotice])
  })

  it('keeps each row its own label and count under either host filter', () => {
    expect(summarize([sshTwin])).toEqual([sshNotice])
    expect(summarize([envTwin])).toEqual([envNotice])
  })

  it('returns labels for exactly the eligible records, never the filtered-out ones', () => {
    // A row-level test cannot see an extra ineligible entry, because no row consumes it.
    const index = buildProjectGroupingIndex(TWIN_GROUPING)
    const repoMap = new Map(TWINS.map((entry) => [entry.id, entry]))

    for (const eligible of [[sshTwin.id], [envTwin.id], [sshTwin.id, envTwin.id]]) {
      const labels = getNoticeHostContextLabels(
        eligible,
        repoMap.keys(),
        repoMap,
        index,
        HOST_LABELS
      )
      expect([...(labels?.keys() ?? [])]).toEqual(eligible)
    }
  })

  it('leaves a single-host project unlabelled even with several records on it', () => {
    // Guards an implementation that counts records instead of distinct host ids.
    const secondLocal: Repo = { ...repo, id: 'repo-local-2', path: '/tmp/quirky-second' }
    const rows = noticeRows([repo], {
      repos: [repo, secondLocal],
      grouping: {
        projects: [{ ...project, sourceRepoIds: [repo.id, secondLocal.id] }],
        projectHostSetups: [projectHostSetups[0]!, setupFor(secondLocal, 'local')]
      }
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]).not.toHaveProperty('hostContextLabel')
  })
})
