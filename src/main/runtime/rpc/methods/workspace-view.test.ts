import '../unused-default-rpc-methods.test-fixture'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../../shared/folder-workspace-types'
import type { PersistedUIState } from '../../../../shared/persisted-ui-state-types'
import type { ProjectGroup } from '../../../../shared/project-group-types'
import { createProjectGroup } from '../../../../shared/project-groups'
import type { Repo } from '../../../../shared/repo-types'
import type { RuntimeListingHostScope } from '../../../../shared/runtime-listing-host-scope'
import type {
  RuntimeWorktreePsSummary,
  RuntimeWorktreeRecord
} from '../../../../shared/runtime-worktree-contracts'
import {
  DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  type WorkspaceViewActivityFilters
} from '../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import {
  NO_WORKSPACE_ROW_FILTERS,
  type WorkspaceViewFilters
} from '../../../../shared/workspace-view/workspace-row-filters'
import type { WorkspaceViewWorktreesResult } from '../../../../shared/workspace-view/workspace-view-listing'
import type { SavedWorkspaceView } from '../../../../shared/workspace-view/workspace-view-ui'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { RpcDispatcher } from '../dispatcher'
import { WORKSPACE_VIEW_METHODS } from './workspace-view'

const paired = vi.hoisted(() => ({ ids: [] as string[] }))
vi.mock('../../../../shared/runtime-environment-store', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listEnvironments: () => paired.ids.map((id) => ({ id }))
}))
vi.mock('../../../../shared/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({ getPath: () => '/tmp/quirky-user-data' })
}))
const needsYou = vi.hoisted(() => ({
  items: null as { counted: boolean; source: { kind?: string; worktreeId: string } }[] | null
}))
vi.mock('../../../needs-you/needs-you-ledger', () => ({
  getNeedsYouLedger: () => needsYou.items && { snapshot: () => needsYou.items }
}))

const DAY_MS = 86_400_000
const REPO: Repo = {
  id: 'repo-1',
  path: '/w/repo-1',
  displayName: 'API',
  badgeColor: '#000000',
  addedAt: 1
}

function view(
  id: string,
  name: string,
  filters: Partial<WorkspaceViewFilters> = {},
  activityFilters: Partial<WorkspaceViewActivityFilters> = {}
): SavedWorkspaceView {
  return {
    id,
    name,
    starred: false,
    filters: { ...NO_WORKSPACE_ROW_FILTERS, ...filters },
    activityFilters: { ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS, ...activityFilters },
    groupBy: 'none',
    sortBy: 'name',
    createdAt: 1
  }
}

function worktree(
  name: string,
  overrides: Partial<RuntimeWorktreeRecord> = {}
): RuntimeWorktreeRecord {
  const path = `/w/${name}`
  return {
    id: `repo-1::${path}`,
    repoId: 'repo-1',
    hostId: 'local',
    path,
    branch: `refs/heads/${name}`,
    head: `head-${name}`,
    isBare: false,
    isMainWorktree: false,
    displayName: name,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: Date.now(),
    tags: [],
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: { path, head: `head-${name}`, branch: name, isBare: false, isMainWorktree: false },
    ...overrides
  }
}

function folderWorkspace(overrides: Partial<FolderWorkspace> = {}): FolderWorkspace {
  return {
    id: 'f1',
    projectGroupId: 'group-1',
    name: 'notes',
    folderPath: '/w/notes',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: Date.now(),
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function psRow(
  worktreeId: string,
  overrides: Partial<RuntimeWorktreePsSummary> = {}
): RuntimeWorktreePsSummary {
  return {
    worktreeId,
    repoId: 'repo-1',
    repo: 'API',
    path: '',
    branch: '',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: true,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: '',
    workspaceStatus: 'todo',
    sortOrder: 0,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: '',
    isPinned: false,
    isActive: false,
    unread: false,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    lastOutputAt: null,
    preview: '',
    status: 'inactive',
    agents: [],
    ...overrides
  }
}

type Host = {
  views?: SavedWorkspaceView[]
  ui?: Partial<PersistedUIState>
  tags?: string[]
  worktrees?: RuntimeWorktreeRecord[]
  folders?: FolderWorkspace[]
  ps?: RuntimeWorktreePsSummary[]
  repos?: Repo[]
  groups?: ProjectGroup[]
  hostScope?: RuntimeListingHostScope
  visits?: Record<string, number>
  prCache?: ReturnType<QuirkyRuntimeService['getGitHubPRCache']>
}

function call(host: Host, method: string, params?: unknown) {
  const worktrees = host.worktrees ?? []
  const folders = host.folders ?? []
  const listManagedWorktrees = vi.fn(async () => ({
    worktrees,
    totalCount: worktrees.length,
    truncated: false,
    hostScope: host.hostScope ?? { hostIds: ['local'], omittedHostIds: [] }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the view methods read only these members, and any other call fails the test.
  const runtime = {
    getRuntimeId: () => 'test-runtime',
    getUIState: () => ({
      groupBy: 'none',
      sortBy: 'name',
      savedWorkspaceViews: host.views ?? [],
      ...host.ui
    }),
    listWorktreeTags: () => (host.tags ?? []).map((name) => ({ name, color: null, createdAt: 1 })),
    listVisibleRepos: () => host.repos ?? [REPO],
    listVisibleFolderWorkspaces: () => folders,
    listProjectGroups: () => host.groups ?? [],
    getGitHubPRCache: () => host.prCache ?? {},
    getWorkspaceSessionForHost: () => ({ lastVisitedAtByWorktreeId: host.visits ?? {} }),
    listManagedWorktrees,
    getWorktreePs: async () => {
      const rows = host.ps ?? [
        ...worktrees.map((row) => psRow(row.id)),
        ...folders.map((row) => psRow(`folder:${row.id}`))
      ]
      return { worktrees: rows, totalCount: rows.length, truncated: false }
    }
  } as unknown as QuirkyRuntimeService
  return new RpcDispatcher({ runtime, methods: WORKSPACE_VIEW_METHODS }).dispatch({
    id: 'view',
    authToken: 'token',
    method,
    params
  })
}

async function result<T>(host: Host, method: string, params?: unknown): Promise<T> {
  const response = await call(host, method, params)
  if (!response.ok) {
    throw new Error(JSON.stringify(response.error))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the method's declared result type.
  return response.result as T
}

/** The display names a view matches, in the order the host returned them. */
async function matched(host: Host, params: { view: string; repo?: string }): Promise<string[]> {
  const page = await result<WorkspaceViewWorktreesResult>(host, 'workspaceView.worktrees', params)
  return page.worktrees.map((row) => row.displayName)
}

beforeEach(() => {
  paired.ids = []
  needsYou.items = null
})

describe('workspaceView.list and workspaceView.show', () => {
  it('lists the built-in views before the saved ones', async () => {
    const host: Host = {
      views: [view('v1', 'In review')],
      ui: { hiddenBuiltinViews: ['needs-you'] }
    }

    await expect(result(host, 'workspaceView.list')).resolves.toMatchObject({
      views: [
        { id: 'all', name: 'All', kind: 'all', starred: true },
        { id: 'needs-you', name: 'Needs you', kind: 'needs-you', starred: false },
        { id: 'v1', name: 'In review', kind: 'saved', starred: false }
      ]
    })
  })

  it("never reports a window's unsaved filters on All", async () => {
    const host = { ui: { hideSleepingWorkspaces: true, workspaceTagFilter: ['urgent'] } }

    await expect(result(host, 'workspaceView.show', { view: 'all' })).resolves.toMatchObject({
      view: { filters: NO_WORKSPACE_ROW_FILTERS }
    })
  })

  it('prefers an exact id, then matches a name without its case', async () => {
    const views = [view('v1', 'v2'), view('v2', 'In review')]

    await expect(result({ views }, 'workspaceView.show', { view: 'v2' })).resolves.toMatchObject({
      view: { name: 'In review' }
    })
    await expect(
      result({ views }, 'workspaceView.show', { view: ' in REVIEW ' })
    ).resolves.toMatchObject({ view: { id: 'v2' } })
  })

  it.each(['workspaceView.show', 'workspaceView.worktrees'])(
    'refuses a missing or ambiguous view: %s',
    async (method) => {
      const views = [view('v1', 'Mine'), view('v2', 'mine')]

      await expect(call({ views }, method, { view: 'gone' })).resolves.toMatchObject({
        ok: false,
        error: { code: 'not_found', data: { reason: 'view_not_found' } }
      })
      await expect(call({ views }, method, { view: 'mine' })).resolves.toMatchObject({
        ok: false,
        error: {
          code: 'conflict',
          data: {
            reason: 'view_ambiguous',
            views: [
              { id: 'v1', name: 'Mine' },
              { id: 'v2', name: 'mine' }
            ]
          }
        }
      })
    }
  )
})

describe('workspaceView.worktrees', () => {
  it('returns git worktrees and folder workspaces in the view order', async () => {
    const host: Host = {
      views: [view('v1', 'Everything')],
      worktrees: [worktree('zebra'), worktree('apple')],
      folders: [folderWorkspace()]
    }

    await expect(matched(host, { view: 'v1' })).resolves.toEqual(['apple', 'notes', 'zebra'])
    await expect(matched(host, { view: 'v1', repo: 'id:repo-1' })).resolves.toEqual([
      'apple',
      'zebra'
    ])
  })

  it('leaves out a folder workspace whose project folder is gone', async () => {
    await expect(
      matched({ folders: [folderWorkspace()], ps: [] }, { view: 'all' })
    ).resolves.toEqual([])
  })

  it("leaves out the avatar's home folder, which the sidebar never lists", async () => {
    await expect(
      matched(
        { folders: [folderWorkspace({ folderPath: '/data/fork-avatar/home' })] },
        { view: 'all' }
      )
    ).resolves.toEqual([])
  })

  it('answers a view that matches nothing with an empty page', async () => {
    const page = await result<WorkspaceViewWorktreesResult>(
      {
        views: [view('v1', 'Urgent', { tags: ['urgent'] })],
        tags: ['urgent'],
        worktrees: [worktree('apple')]
      },
      'workspaceView.worktrees',
      { view: 'v1' }
    )

    expect(page).toMatchObject({
      worktrees: [],
      totalCount: 0,
      truncated: false,
      hostScope: { hostIds: ['local'], omittedHostIds: [] },
      view: { id: 'v1', deletedTags: [], unresolvedTags: [] }
    })
  })

  it('matches a tag a worktree or folder workspace inherits from its project or group', async () => {
    const host: Host = {
      views: [view('v1', 'Service', { tags: ['service'] })],
      tags: ['service'],
      repos: [{ ...REPO, projectGroupId: 'group-1' }],
      groups: [
        {
          ...createProjectGroup({ name: 'Team', createdFrom: 'manual', tabOrder: 0 }),
          id: 'group-1',
          tags: ['service']
        }
      ],
      // the runtime stamps what each worktree inherits before the view reads it
      worktrees: [worktree('apple', { inheritedTags: ['service'] }), worktree('zebra')],
      folders: [
        folderWorkspace(),
        folderWorkspace({ id: 'f2', projectGroupId: 'group-2', name: 'x' })
      ]
    }
    await expect(matched(host, { view: 'v1' })).resolves.toEqual(['apple', 'notes'])
  })

  it('ignores a deleted tag, unless a paired server may still have it', async () => {
    const host: Host = {
      views: [view('v1', 'Release', { tags: ['release', 'later'] })],
      tags: ['Later'],
      worktrees: [worktree('apple', { tags: ['Later'] }), worktree('zebra')]
    }
    const show = () => result(host, 'workspaceView.show', { view: 'v1' })

    await expect(show()).resolves.toMatchObject({
      view: { filters: { tags: ['later'] }, deletedTags: ['release'], unresolvedTags: [] }
    })
    await expect(matched(host, { view: 'v1' })).resolves.toEqual(['apple'])

    paired.ids = ['env-1']
    await expect(show()).resolves.toMatchObject({
      view: {
        filters: { tags: ['release', 'later'] },
        deletedTags: [],
        unresolvedTags: ['release']
      }
    })
  })

  it('hides sleeping worktrees but keeps the main one and one ps does not list', async () => {
    const rows = [
      worktree('awake'),
      worktree('asleep'),
      worktree('main', { isMainWorktree: true }),
      worktree('unlisted')
    ]

    await expect(
      matched(
        {
          views: [
            view('v1', 'Live', { hideSleepingWorkspaces: true }, { activityWindow: 'live-only' })
          ],
          worktrees: rows,
          ps: rows
            .slice(0, 3)
            .map((row) => psRow(row.id, { hasHostSidebarActivity: row.displayName === 'awake' }))
        },
        { view: 'v1' }
      )
    ).resolves.toEqual(['awake', 'main', 'unlisted'])
  })

  it('ages rows by their latest activity or visit', async () => {
    const old = Date.now() - 10 * DAY_MS
    const host: Host = {
      views: [view('v1', 'This week', {}, { activityWindow: 'week' })],
      worktrees: [
        worktree('fresh'),
        worktree('stale', { lastActivityAt: old }),
        worktree('visited', { lastActivityAt: old })
      ],
      folders: [folderWorkspace({ lastActivityAt: old })],
      visits: { 'repo-1::/w/visited': Date.now() }
    }

    await expect(matched(host, { view: 'v1' })).resolves.toEqual(['fresh', 'visited'])
  })

  it('applies the archived and review filters', async () => {
    const pr = {
      number: 7,
      title: 'Done',
      state: 'closed',
      url: 'https://github.com/acme/api/pull/7',
      checksStatus: 'success',
      updatedAt: '2026-01-01T00:00:00Z',
      mergeable: 'UNKNOWN'
    } as const
    const host: Host = {
      views: [
        view('open', 'Open', {}, { hideCompletedReviewWorkspaces: true }),
        view('kept', 'Archived too', {}, { hideArchivedWorkspaces: false })
      ],
      worktrees: [
        worktree('archived', { isArchived: true }),
        worktree('closed'),
        worktree('unknown')
      ],
      prCache: { 'repo-1::closed': { data: pr, fetchedAt: 1 } }
    }

    await expect(matched(host, { view: 'open' })).resolves.toEqual(['unknown'])
    await expect(matched(host, { view: 'kept' })).resolves.toEqual([
      'archived',
      'closed',
      'unknown'
    ])
  })

  it('keeps hidden projects out', async () => {
    await expect(
      matched(
        { worktrees: [worktree('apple')], repos: [{ ...REPO, hiddenAt: 1 }] },
        { view: 'all' }
      )
    ).resolves.toEqual([])
  })

  it('matches only rows that need the user in Needs you', async () => {
    const rows = [worktree('blocked'), worktree('idle')]

    await expect(
      matched(
        {
          worktrees: rows,
          folders: [folderWorkspace()],
          ps: [
            psRow(rows[0].id, { status: 'permission' }),
            psRow(rows[1].id),
            psRow('folder:f1', { status: 'permission' })
          ]
        },
        { view: 'needs you' }
      )
    ).resolves.toEqual(['blocked', 'notes'])
  })

  it("takes who waits from this machine's Needs you list, and from ps on an SSH host", async () => {
    const rows = [
      worktree('asked'),
      worktree('cleared'),
      worktree('update'),
      worktree('remote', { hostId: 'ssh:box' })
    ]
    needsYou.items = [
      { counted: true, source: { worktreeId: rows[0].id } },
      { counted: false, source: { worktreeId: rows[2].id } }
    ]

    await expect(
      matched(
        {
          worktrees: rows,
          repos: [REPO, { ...REPO, connectionId: 'box' }],
          ps: [
            psRow(rows[0].id),
            psRow(rows[1].id, { status: 'permission' }),
            psRow(rows[2].id),
            psRow(rows[3].id, { hostId: 'ssh:box', status: 'permission' })
          ]
        },
        { view: 'needs-you' }
      )
    ).resolves.toEqual(['asked', 'remote'])
  })

  it('lists an SSH workspace whose only wait is an open ask', async () => {
    const rows = ['asked', 'finished', 'idle'].map((name) => worktree(name, { hostId: 'ssh:box' }))
    needsYou.items = [
      { counted: true, source: { kind: 'ask', worktreeId: rows[0].id } },
      { counted: false, source: { kind: 'ask', worktreeId: rows[1].id } }
    ]

    await expect(
      matched(
        {
          worktrees: rows,
          repos: [{ ...REPO, connectionId: 'box' }],
          ps: rows.map((row) => psRow(row.id, { hostId: 'ssh:box' }))
        },
        { view: 'needs-you' }
      )
    ).resolves.toEqual(['asked'])
  })

  it('keeps failing checks in Needs you only while the review is current', async () => {
    const failing = {
      number: 7,
      title: 'Broken',
      state: 'open',
      url: 'https://github.com/acme/api/pull/7',
      checksStatus: 'failure',
      updatedAt: '2026-01-01T00:00:00Z',
      mergeable: 'UNKNOWN'
    } as const

    await expect(
      matched(
        {
          worktrees: [worktree('failing'), worktree('reused')],
          prCache: {
            'repo-1::failing': { data: failing, fetchedAt: 1 },
            'repo-1::reused': {
              data: { ...failing, state: 'merged', headSha: 'older-head' },
              fetchedAt: 1
            }
          }
        },
        { view: 'needs-you' }
      )
    ).resolves.toEqual(['failing'])
  })

  it('counts every match past the limit and reports only the hosts the view shows', async () => {
    const page = await result<WorkspaceViewWorktreesResult>(
      {
        views: [view('v1', 'Two hosts', { visibleHostIds: ['ssh:box', 'runtime:env-1'] })],
        worktrees: [
          worktree('a', { hostId: 'ssh:box' }),
          worktree('b', { hostId: 'ssh:box' }),
          worktree('here')
        ],
        repos: [{ ...REPO, connectionId: 'box' }, REPO],
        hostScope: { hostIds: ['local', 'ssh:box'], omittedHostIds: ['runtime:env-1'] }
      },
      'workspaceView.worktrees',
      { view: 'v1', limit: 1 }
    )

    expect(page).toMatchObject({
      worktrees: [{ displayName: 'a' }],
      totalCount: 2,
      truncated: true,
      hostScope: { hostIds: ['ssh:box'], omittedHostIds: ['runtime:env-1'] }
    })
  })
})
