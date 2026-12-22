import { getExecutionHostLabel } from '../../../../shared/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project-group-types'
import type { ProjectGroupingModel } from '../../../../shared/project-section-grouping'
import { getLogicalRepoOrderRankById } from '../../../../shared/project-section-order'
import type {
  PendingCreationRef,
  Row,
  WorktreeGroupBy
} from '../../../../shared/sidebar-list/row-types'
import type { ProjectOrderBy } from '../../../../shared/ui-chrome-types'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import { buildRows } from './worktree-list/grouping/build-rows.test-fixture'
import type { Project, ProjectHostSetup } from '../../../../shared/project-types'
import type { Repo } from '../../../../shared/repo-types'
import type { DetectedWorktree, Worktree } from '../../../../shared/worktree/types'

export const LOCAL_HOST_LABEL = getExecutionHostLabel('local')

export const repo: Repo = {
  id: 'repo-1',
  path: '/tmp/quirky',
  displayName: 'quirky',
  badgeColor: '#000000',
  addedAt: 0
}

export const worktree: Worktree = {
  id: 'wt-1',
  repoId: repo.id,
  path: '/tmp/quirky-feature',
  branch: 'refs/heads/feature/super-critical',
  head: 'abc123',
  isBare: false,
  isMainWorktree: false,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  comment: '',
  isUnread: false,
  isPinned: false,
  displayName: 'feature/super-critical',
  sortOrder: 0,
  lastActivityAt: 0
}

export const repoMap = new Map([[repo.id, repo]])

export const remoteRepo: Repo = {
  id: 'repo-remote',
  path: '/home/alice/quirky',
  displayName: 'quirky',
  badgeColor: '#111111',
  addedAt: 1,
  connectionId: 'gpu-vm'
}

export const remoteWorktree: Worktree = {
  ...worktree,
  id: 'wt-remote',
  repoId: remoteRepo.id,
  path: '/home/alice/quirky-feature',
  displayName: 'remote feature'
}

export const project: Project = {
  id: 'github:stablyai/orca',
  displayName: 'Quirky',
  badgeColor: '#737373',
  sourceRepoIds: [repo.id, remoteRepo.id],
  createdAt: 1,
  updatedAt: 1
}

export const projectHostSetups: ProjectHostSetup[] = [
  {
    id: repo.id,
    projectId: project.id,
    hostId: 'local',
    repoId: repo.id,
    path: repo.path,
    displayName: repo.displayName,
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: remoteRepo.id,
    projectId: project.id,
    hostId: 'ssh:gpu-vm',
    repoId: remoteRepo.id,
    path: remoteRepo.path,
    displayName: remoteRepo.displayName,
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  }
]

export function makeDetectedWorktree(overrides: Partial<DetectedWorktree> = {}): DetectedWorktree {
  return {
    ...worktree,
    id: overrides.id ?? `${repo.id}::/tmp/${overrides.displayName ?? 'hidden'}`,
    path: overrides.path ?? `/tmp/${overrides.displayName ?? 'hidden'}`,
    displayName: overrides.displayName ?? 'hidden',
    visible: false,
    selectedCheckout: false,
    ownership: 'external',
    ...overrides
  }
}

export function makeProjectGroup(overrides: Partial<ProjectGroup> = {}): ProjectGroup {
  return {
    id: 'group-1',
    name: 'Platform',
    parentPath: '/platform',
    parentGroupId: null,
    createdFrom: 'folder-scan',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

export function makeFolderWorkspace(overrides: Partial<FolderWorkspace> = {}): FolderWorkspace {
  return {
    id: 'folder-workspace-1',
    projectGroupId: 'group-root',
    name: 'Refund fix',
    folderPath: '/monorepo',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 10,
    lastActivityAt: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

export type SidebarRowsOptions = {
  repos?: readonly Repo[]
  collapsed?: readonly string[]
  /** Repo ids in manual order. */
  repoOrder?: readonly string[]
  projectOrderBy?: ProjectOrderBy
  lineage?: Record<string, WorktreeLineage>
  worktreeMap?: Map<string, Worktree>
  nestLineage?: boolean
  showPinnedInGroups?: boolean
  projectGroups?: readonly ProjectGroup[]
  placeholderRepoIds?: readonly string[]
  imported?: readonly (readonly [Repo, DetectedWorktree[]])[]
  inbox?: readonly (readonly [Repo, DetectedWorktree[]])[]
  pending?: readonly PendingCreationRef[]
  grouping?: ProjectGroupingModel
  folderWorkspaces?: readonly FolderWorkspace[]
  hostLabels?: ReadonlyMap<string, string>
}

export function buildSidebarRows(
  groupBy: WorktreeGroupBy,
  worktrees: Worktree[],
  options: SidebarRowsOptions = {}
): Row[] {
  const { repos = [repo], repoOrder, showPinnedInGroups } = options
  return buildRows(
    groupBy,
    worktrees,
    new Map(repos.map((entry) => [entry.id, entry])),
    null,
    new Set(options.collapsed),
    repoOrder && getLogicalRepoOrderRankById(repoOrder),
    undefined,
    options.projectOrderBy,
    options.lineage,
    options.worktreeMap,
    options.nestLineage,
    showPinnedInGroups ? ({ showPinnedWorktreesInGroups: true } as never) : undefined,
    options.projectGroups,
    new Set(options.placeholderRepoIds),
    new Map(
      options.imported?.map(([owner, hiddenWorktrees]) => [
        owner.id,
        { repo: owner, hiddenWorktrees }
      ])
    ),
    new Map(
      options.inbox?.map(([owner, inboxWorktrees]) => [owner.id, { repo: owner, inboxWorktrees }])
    ),
    options.pending,
    options.grouping,
    options.folderWorkspaces,
    options.hostLabels
  )
}

export function headerRows(rows: Row[]): Extract<Row, { type: 'header' }>[] {
  return rows.filter((row) => row.type === 'header')
}

export function headerKeys(rows: Row[]): string[] {
  return headerRows(rows).map((row) => row.key)
}

export function itemRows(rows: Row[]): Extract<Row, { type: 'item' }>[] {
  return rows.filter((row) => row.type === 'item')
}
