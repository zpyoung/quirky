import { createElement, Fragment, useLayoutEffect, useState, type ReactNode } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { useTagCatalogStore } from '@/components/sidebar/worktree-tags/tag-catalog-store'
import { LOCAL_TAG_HOST_KEY } from '@/components/sidebar/worktree-tags/merge-tag-catalogs'
import { useWorkspaceViewWindowStore } from '@/components/sidebar/workspace-views/workspace-view-window-store'
import { getDefaultSettings } from '../../../src/shared/constants'
import type { Repo } from '../../../src/shared/repo-types'
import type { RepositoryHomepage } from '../../../src/shared/repository-homepages'
import type { Worktree } from '../../../src/shared/worktree/types'
import type { ProjectGroup } from '../../../src/shared/project-group-types'
import type { WorktreeTag } from '../../../src/shared/worktree-tags/worktree-tag-types'
import type {
  FolderWorkspacePathStatus,
  FolderWorkspacePathStatusRequest
} from '../../../src/shared/folder-workspace-path-status'
import type { SshConnectionState } from '../../../src/shared/ssh-types'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../src/shared/workspace-view/workspace-row-filters'
import type { StoryEnvironment } from '../environment'

const root = '/story/projects'
const buildHost = 'story-build-host'
const sshHostId: `ssh:${string}` = `ssh:${buildHost}`
const savedId = 'story-release'
const tags: WorktreeTag[] = [{ name: 'Release', color: 'purple', createdAt: 1 }]

export type RepositoryPreview =
  | 'projects'
  | 'chooser'
  | 'providers'
  | 'other'
  | 'offline'
  | 'error'
  | 'narrow'

const githubOrigin = {
  remoteName: 'origin',
  provider: 'github',
  url: 'https://github.com/zach/beacon'
} satisfies RepositoryHomepage
const gitlabOrigin = {
  remoteName: 'origin',
  provider: 'gitlab',
  url: 'https://gitlab.com/team/atlas'
} satisfies RepositoryHomepage

const repositoryHomepages = {
  projects: { atlas: [gitlabOrigin], beacon: [githubOrigin] },
  chooser: {
    atlas: [],
    beacon: [
      { remoteName: 'mirror', provider: 'github', url: 'https://github.com/ops/beacon' },
      { remoteName: 'release', provider: 'gitlab', url: 'https://gitlab.com/team/beacon' }
    ]
  },
  providers: {
    atlas: [
      { remoteName: 'origin', provider: 'azure', url: 'https://dev.azure.com/team/Apps/_git/atlas' }
    ],
    beacon: [
      { remoteName: 'origin', provider: 'bitbucket', url: 'https://bitbucket.org/team/beacon' }
    ]
  },
  other: {
    atlas: [
      { remoteName: 'origin', provider: 'other', url: 'https://code.example.org/team/atlas' }
    ],
    beacon: [
      { remoteName: 'origin', provider: 'codeberg', url: 'https://codeberg.org/team/beacon' }
    ]
  },
  offline: { atlas: [gitlabOrigin], beacon: [githubOrigin] },
  error: { atlas: [gitlabOrigin], beacon: [githubOrigin] },
  narrow: { atlas: [gitlabOrigin], beacon: [githubOrigin] }
} satisfies Record<RepositoryPreview, { atlas: RepositoryHomepage[]; beacon: RepositoryHomepage[] }>

export type WorkspaceScenario =
  | 'Projects'
  | 'StatusGroups'
  | 'Hidden'
  | 'Saved'
  | 'Filtered'
  | 'Lineage'
  | 'Empty'
  | 'Discovering'
  | 'Remote'
  | 'RemoteRetry'
  | 'Stale'
  | 'Card'
  | 'Agents'
  | 'Pinned'
  | 'Rename'
  | 'Deleting'
  | 'Board'

const cardStories: readonly WorkspaceScenario[] = [
  'Card',
  'Agents',
  'Pinned',
  'Rename',
  'Deleting',
  'Remote',
  'RemoteRetry'
]

function makeRepo(id: string, displayName: string, updates: Partial<Repo> = {}): Repo {
  return { id, path: `${root}/${id}`, displayName, badgeColor: '#7188e8', addedAt: 1, ...updates }
}

function makeWorktree(
  repo: Repo,
  slug: string,
  displayName: string,
  updates: Partial<Worktree> = {}
): Worktree {
  const path = updates.path ?? `${repo.path}/.worktrees/${slug}`
  return {
    id: `${repo.id}::${path}`,
    instanceId: `story-${slug}`,
    repoId: repo.id,
    path,
    displayName,
    branch: `refs/heads/${slug}`,
    head: 'a1209bc',
    isBare: false,
    isMainWorktree: false,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    ...updates
  }
}

function restorePatch<T extends object>(state: T, patch: Partial<T>): Partial<T> {
  const previous: Partial<T> = {}
  for (const key in patch) {
    previous[key] = state[key]
  }
  return previous
}

function mountWorkspaceScenario(
  scenario: WorkspaceScenario,
  environment: StoryEnvironment,
  storyId: string,
  preview?: RepositoryPreview
): () => void {
  const initial = useAppStore.getState()
  const cardOnly = cardStories.includes(scenario)
  const empty =
    scenario === 'Empty' ||
    scenario === 'Discovering' ||
    (!cardOnly && environment.data === 'empty')
  const ssh =
    scenario === 'Remote' ||
    scenario === 'RemoteRetry' ||
    preview === 'offline' ||
    environment.connection !== 'local'
  const homepages = preview && repositoryHomepages[preview]
  const group: ProjectGroup = {
    id: 'story-platform',
    name: 'Platform',
    parentPath: `${root}/platform`,
    parentGroupId: null,
    createdFrom: 'folder-scan',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1
  }
  const repo = makeRepo(`atlas-${storyId}`, 'Atlas', {
    projectGroupId: scenario === 'Projects' || scenario === 'Stale' ? group.id : undefined,
    ...(ssh && { connectionId: buildHost, executionHostId: sshHostId }),
    ...(homepages && { repositoryHomepages: homepages.atlas })
  })
  const other = makeRepo(
    'story-beacon',
    scenario === 'Projects' && environment.content === 'longNames'
      ? 'Beacon rendering service for desktop'
      : 'Beacon',
    {
      ...(homepages && { repositoryHomepages: homepages.beacon }),
      ...(preview === 'narrow' && { tags: ['Release'] })
    }
  )
  const hidden = makeRepo('story-observatory', 'Observatory', { hiddenAt: 1 })
  const displayName =
    environment.content === 'longNames'
      ? 'Keyboard navigation and accessibility across all workspace panels'
      : environment.content === 'unicode'
        ? 'Keyboard shortcuts — 快捷键'
        : 'Keyboard shortcuts'
  const main = makeWorktree(repo, 'keyboard-shortcuts', displayName, {
    tags: ['Release'],
    workspaceStatus: 'story-review',
    isPinned: scenario === 'Pinned',
    ...(ssh && { hostId: sshHostId }),
    ...(environment.content === 'longPaths' && {
      path: `${repo.path}/fixtures/nested/deeply/within/worktrees/accessibility/keyboard-shortcuts`
    })
  })
  const child = makeWorktree(repo, 'shortcut-docs', 'Shortcut documentation', {
    workspaceStatus: 'story-progress'
  })
  const backlog = makeWorktree(other, 'index-metrics', 'Index metrics', {
    workspaceStatus: 'story-progress'
  })
  const repos = empty
    ? []
    : [repo, ...(!cardOnly ? [other] : []), ...(scenario === 'Hidden' ? [hidden] : [])]
  const worktreesByRepo = empty
    ? {}
    : {
        [repo.id]: [main, ...(scenario === 'Lineage' ? [child] : [])],
        ...(!cardOnly && { [other.id]: [backlog] })
      }
  const now = Date.now()
  const parentTab = 'story-coordinator'
  const childTab = 'story-specialist'
  const parentPane = `${parentTab}:b7d02a3b-f002-4bf3-8ee4-57f27f355b3b`
  const childPane = `${childTab}:67b320d1-4ad0-42c9-88e1-781398a12e49`
  const savedViews = [
    {
      id: savedId,
      name: 'Release desk',
      starred: true,
      groupBy: 'repo',
      sortBy: 'name',
      createdAt: 1,
      filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: ['release'] }
    }
  ] satisfies AppState['savedWorkspaceViews']
  const folderStatus = (
    scope: FolderWorkspacePathStatusRequest['scope']
  ): FolderWorkspacePathStatus => {
    const path =
      scope === 'folder-workspace' ? `${group.parentPath}/notes` : (group.parentPath ?? root)
    return scenario === 'Stale' && scope === 'folder-workspace'
      ? { path, exists: false, reason: 'missing' }
      : { path, exists: true }
  }
  const patch: Partial<AppState> = {
    repos,
    worktreesByRepo,
    projectGroups: scenario === 'Projects' || scenario === 'Stale' ? [group] : [],
    startupWorktreeRefreshCompleted: scenario !== 'Discovering',
    sidebarOpen: true,
    sidebarWidth: preview === 'narrow' ? 240 : 330,
    sidebarBody: 'workspaces',
    persistedUIReady: false,
    groupBy: scenario === 'StatusGroups' ? 'workspace-status' : 'repo',
    setGroupBy: (groupBy) => useAppStore.setState({ groupBy }),
    sortBy: 'name',
    workspaceHostScope: 'all',
    visibleWorkspaceHostIds: null,
    filterRepoIds: [],
    workspaceTagFilter: scenario === 'Filtered' ? ['release'] : [],
    savedWorkspaceViews: scenario === 'Saved' ? savedViews : [],
    runtimeEnvironments: [],
    pendingTagCatalogOps: [],
    workspaceViewSections: [],
    worktreeCardProperties: scenario === 'Agents' ? ['tags', 'inline-agents'] : ['tags'],
    agentActivityDisplayMode: 'full',
    settings: { ...getDefaultSettings('/story'), experimentalNewWorktreeCardStyle: true },
    activeWorktreeId: preview ? main.id : null,
    workspaceStatuses: [
      { id: 'story-progress', label: 'In progress', color: 'blue' },
      { id: 'story-review', label: 'Review', color: 'purple' },
      { id: 'story-done', label: 'Done', color: 'green' }
    ],
    setWorkspaceStatuses: (workspaceStatuses) => useAppStore.setState({ workspaceStatuses }),
    workspaceBoardColumnWidth: initial.workspaceBoardColumnWidth,
    setWorkspaceBoardColumnWidth: (workspaceBoardColumnWidth) =>
      useAppStore.setState({ workspaceBoardColumnWidth }),
    syncTaskStatusFromWorkspaceBoard: false,
    setSyncTaskStatusFromWorkspaceBoard: (syncTaskStatusFromWorkspaceBoard) =>
      useAppStore.setState({ syncTaskStatusFromWorkspaceBoard }),
    collapsedGroups: new Set(),
    setCollapsedGroups: (collapsedGroups) => useAppStore.setState({ collapsedGroups }),
    toggleCollapsedGroup: (key) => {
      const collapsedGroups = new Set(useAppStore.getState().collapsedGroups)
      if (collapsedGroups.has(key)) {
        collapsedGroups.delete(key)
      } else {
        collapsedGroups.add(key)
      }
      useAppStore.setState({ collapsedGroups })
    },
    ...(scenario === 'Lineage' && {
      worktreeLineageById: {
        [child.id]: {
          worktreeId: child.id,
          worktreeInstanceId: 'story-shortcut-docs',
          parentWorktreeId: main.id,
          parentWorktreeInstanceId: 'story-keyboard-shortcuts',
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      } satisfies AppState['worktreeLineageById']
    }),
    ...(ssh && {
      sshTargetsHydrated: true,
      sshTargetLabels: new Map([[buildHost, 'Build server']]),
      sshConnectionStates: new Map<string, SshConnectionState>([
        [
          buildHost,
          {
            targetId: buildHost,
            status:
              scenario === 'RemoteRetry'
                ? 'error'
                : preview === 'offline'
                  ? 'disconnected'
                  : environment.connection === 'remote'
                    ? 'connected'
                    : environment.connection === 'reconnecting'
                      ? 'reconnecting'
                      : 'disconnected',
            error: null,
            reconnectAttempt: 0
          }
        ]
      ]),
      setSshConnectionState: (targetId: string, state: SshConnectionState) => {
        useAppStore.setState(({ sshConnectionStates }) => ({
          sshConnectionStates: new Map(sshConnectionStates).set(targetId, state)
        }))
      }
    }),
    ...(scenario === 'Deleting' && {
      deleteStateByWorktreeId: {
        [main.id]: { isDeleting: true, error: null, canForceDelete: false, forceDeleteReason: null }
      }
    }),
    ...(scenario === 'Agents' && {
      tabsByWorktree: {
        [main.id]: [
          {
            id: parentTab,
            worktreeId: main.id,
            title: 'Coordinator',
            ptyId: null,
            customTitle: 'Coordinator',
            color: null,
            sortOrder: 0,
            createdAt: 1
          },
          {
            id: childTab,
            worktreeId: main.id,
            title: 'Specialist',
            ptyId: null,
            customTitle: 'Specialist',
            color: null,
            sortOrder: 1,
            createdAt: 1
          }
        ]
      },
      agentStatusByPaneKey: {
        [parentPane]: {
          paneKey: parentPane,
          tabId: parentTab,
          worktreeId: main.id,
          agentType: 'claude',
          state: 'working',
          prompt: 'Coordinate the keyboard audit',
          updatedAt: now,
          stateStartedAt: now,
          stateHistory: []
        },
        [childPane]: {
          paneKey: childPane,
          tabId: childTab,
          worktreeId: main.id,
          agentType: 'codex',
          state: 'working',
          prompt: 'Review focus order',
          updatedAt: now,
          stateStartedAt: now,
          stateHistory: [],
          orchestration: {
            parentPaneKey: parentPane,
            taskId: 'story-focus-order',
            dispatchId: 'story-focus-order-dispatch'
          }
        }
      } satisfies AppState['agentStatusByPaneKey']
    }),
    ...(scenario === 'Stale' ||
    scenario === 'Projects' ||
    (!empty && environment.workspace === 'folder')
      ? {
          projectGroups: [group],
          folderWorkspaces: [
            {
              id: 'story-notes',
              projectGroupId: group.id,
              name: 'Research notes',
              folderPath: `${group.parentPath}/notes`,
              linkedTask: null,
              comment: '',
              isArchived: false,
              isUnread: false,
              isPinned: false,
              sortOrder: 0,
              lastActivityAt: 1,
              createdAt: 1,
              updatedAt: 1
            }
          ],
          getFreshFolderWorkspacePathStatus: (request: FolderWorkspacePathStatusRequest) =>
            folderStatus(request.scope),
          fetchFolderWorkspacePathStatus: async (request: FolderWorkspacePathStatusRequest) =>
            folderStatus(request.scope)
        }
      : {}),
    setWorkspaceTagFilter: (names) => useAppStore.setState({ workspaceTagFilter: [...names] }),
    setRenamingWorktreeId: (request) =>
      useAppStore.setState({
        renamingWorktreeId: typeof request === 'string' ? { worktreeId: request } : request
      }),
    updateWorktreeMeta: async (id, { displayName, workspaceStatus, isPinned, manualOrder }) => {
      patchWorktrees([id], {
        ...(displayName === undefined ? {} : { displayName }),
        ...(workspaceStatus === undefined ? {} : { workspaceStatus }),
        ...(isPinned === undefined ? {} : { isPinned }),
        ...(manualOrder === undefined ? {} : { manualOrder })
      })
      return { ok: true }
    },
    updateWorktreesMeta: async (updates) => {
      for (const { worktreeId, updates: patch } of updates) {
        await useAppStore.getState().updateWorktreeMeta(worktreeId, patch)
      }
    },
    setWorktreesPinnedAndReveal: (items, isPinned) =>
      patchWorktrees(
        items.map(({ id }) => id),
        { isPinned }
      ),
    updateRepo: async (id, update) => {
      const repo = useAppStore.getState().repos.find((candidate) => candidate.id === id)
      if (!repo) {
        return false
      }
      const changed = { ...repo }
      if (update.hiddenAt === null) {
        delete changed.hiddenAt
      } else if (update.hiddenAt !== undefined) {
        changed.hiddenAt = update.hiddenAt
      }
      useAppStore.setState(({ repos }) => ({
        repos: repos.map((candidate) => (candidate.id === id ? changed : candidate))
      }))
      return true
    },
    renamingWorktreeId: scenario === 'Rename' ? { worktreeId: main.id } : null,
    fetchAllWorktrees: async () => {},
    recordFeatureInteraction: async () => {}
  }
  const previous = restorePatch(initial, patch)
  const previousCatalog = useTagCatalogStore.getState()
  const previousView = useWorkspaceViewWindowStore.getState()
  const bridge = Object.getOwnPropertyDescriptor(window, 'api')
  const api = window.api
  const reposApi: Pick<Window['api']['repos'], 'onChanged'> = { onChanged: () => () => {} }
  const sshApi: Pick<Window['api']['ssh'], 'connect'> = {
    connect: async ({ targetId }) => {
      if (targetId !== buildHost) {
        throw new Error('Unknown story host')
      }
      return { targetId, status: 'connected', error: null, reconnectAttempt: 0 }
    }
  }
  const runtimeApi: Pick<Window['api']['runtime'], 'call'> = {
    call: async ({ method }) =>
      method === 'worktreeTag.list'
        ? { id: 'story-tags', ok: true, result: { tags }, _meta: { runtimeId: 'story' } }
        : { id: 'story-tags', ok: false, error: { code: 'method_not_found', message: method } }
  }
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ...api,
      repos: { ...api?.repos, ...reposApi },
      ssh: { ...api?.ssh, ...sshApi },
      runtime: { ...api?.runtime, ...runtimeApi }
    }
  })
  useTagCatalogStore.setState({ tagsByHost: { [LOCAL_TAG_HOST_KEY]: tags } })
  useWorkspaceViewWindowStore.setState({
    activeViewId: scenario === 'Saved' ? savedId : 'all',
    drafts: {},
    showArchived: false,
    setActiveViewId: (activeViewId) => useWorkspaceViewWindowStore.setState({ activeViewId })
  })
  useAppStore.setState(patch)
  return () => {
    useAppStore.setState(previous)
    useTagCatalogStore.setState(previousCatalog)
    useWorkspaceViewWindowStore.setState(previousView)
    if (bridge) {
      Object.defineProperty(window, 'api', bridge)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
}

type WorkspaceScenarioProps = {
  scenario: WorkspaceScenario
  environment: StoryEnvironment
  storyId: string
  preview?: RepositoryPreview
}

function WorkspaceFixture({
  scenario,
  environment,
  storyId,
  preview,
  onReady
}: WorkspaceScenarioProps & { onReady: (ready: boolean) => void }): null {
  useLayoutEffect(() => {
    const restore = mountWorkspaceScenario(scenario, environment, storyId, preview)
    onReady(true)
    return restore
  }, [scenario, environment, storyId, preview, onReady])
  return null
}

export function WorkspaceScenarioScope({
  children,
  ...fixture
}: WorkspaceScenarioProps & { children: ReactNode }): ReactNode {
  const [ready, setReady] = useState(false)
  // Mount the fixture before revealing the view, but clean up its layout effect after the view.
  return createElement(
    Fragment,
    null,
    ready ? children : null,
    createElement(WorkspaceFixture, { ...fixture, onReady: setReady })
  )
}

function patchWorktrees(ids: readonly string[], updates: Partial<Worktree>): void {
  useAppStore.setState(({ worktreesByRepo }) => ({
    worktreesByRepo: Object.fromEntries(
      Object.entries(worktreesByRepo).map(([repoId, worktrees]) => [
        repoId,
        worktrees.map((worktree) =>
          ids.includes(worktree.id) ? { ...worktree, ...updates } : worktree
        )
      ])
    )
  }))
}
