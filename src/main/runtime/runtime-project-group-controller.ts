import type { WorkspaceAttachmentMutation } from '../../shared/workspace-attachment-mutation'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { DiffCommentChanges } from '../../shared/diff-comment-changes'
import type { ProjectGroup, ProjectGroupUpdate } from '../../shared/project-group-types'
import type { Repo } from '../../shared/repo-types'
import type { WorktreeArchiveWarningCode } from '../../shared/runtime-worktree-contracts'
import type {
  FolderWorkspacePathStatus,
  FolderWorkspacePathStatusRequest
} from '../../shared/folder-workspace-path-status'
import {
  assertFolderWorkspacePathUsable,
  folderWorkspacePathRefusal,
  getFolderWorkspacePathStatus,
  getFolderWorkspacePathStatusForPath
} from '../project-groups/folder-workspace-path-status'
import { FolderWorkspaceCreateRefusedError } from '../project-groups/folder-workspace-create-refusal'
import type { RuntimeStore } from './runtime-store-contract'
import {
  runtimeVisibleFolderWorkspaces,
  runtimeVisibleProjectGroups
} from './runtime-visible-catalog'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import { ensureFolderWorkspacePortBlock } from '../ports/workspace-port-block-assignment'
import { invalidateAuthorizedRootsCache } from '../ipc/registered-worktree-roots-cache'
import {
  assertWslMoveProjectWritable,
  assertWslMoveRepoWritable,
  isLocalWslMoveRow,
  shouldDropWslMoveProjectUpdate
} from '../persistence/moving-wsl-projects/wsl-move-scope-guard'
import {
  markDetachedLedgers,
  type DetachedLedgerRemoval,
  type ExpectedLedgerRevision,
  type LedgerCatalogRemoval
} from './runtime-ledger-catalog-removal'
import {
  archiveProjectGroupFolderWorkspace,
  startProjectGroupFolderSetup,
  type FolderSetupProvision
} from '../project-groups/project-group-folder-hooks'
import {
  FOLDER_ARCHIVE_REVIEW_CHANGED,
  FOLDER_ARCHIVE_REVIEW_VERSION,
  type GroupFolderArchivePreview
} from '../../shared/rpc-contract/folder-archive-review'
import { isRepoOnCatalogHost } from '../../shared/execution-host'
import { archiveCommandReview } from '../archive-hook-approval'
import { isQuirkyYamlFieldWithinLimit } from '../../shared/quirky-yaml-file-limit'
import { removeFolderWorkspaceSetupRunner } from '../folder-workspace-hooks'
import type { RemoveWorktreeResult } from '../../shared/worktree/create-types'
import { sidebarRemovalCurrent } from '../sidebar-removal-review'
import { assertWorkspaceNotHeldForRemoval } from '../workspace-cleanup-holds'

type FolderRemovalOptions = Parameters<typeof archiveProjectGroupFolderWorkspace>[3] & {
  sidebarRemovalReceipt?: string
}

type RuntimeProjectGroupDependencies = {
  getStore: () => RuntimeStore | null
  // `connectionId` narrows twins by their SSH target; undefined keeps the plain selector.
  resolveRepo: (selector: string, connectionId?: string | null) => Promise<Repo>
  notifyReposChanged: () => void
  forgetTerminalTopology?: (repoId: string) => void
  invalidateResolvedWorktrees?: () => void
  invalidateWorktreeScan?: (repoId: string) => void
  withCatalogRemoval?: LedgerCatalogRemoval
  resolveFolderConnectionId: (workspace: FolderWorkspace) => string | null
  teardownFolderWorkspacePtys: (worktreeId: string, connectionId: string | null) => Promise<void>
  cleanupRemovedFolderWorkspaceState: (worktreeId: string) => void
  sleepFolderWorkspace: (worktreeId: string) => Promise<unknown>
  provisionFolderSetup?: FolderSetupProvision
}

type FolderWorkspaceUpdates = Partial<
  Pick<
    FolderWorkspace,
    | 'name'
    | 'folderPath'
    | 'linkedTask'
    | 'linkedItems'
    | 'linkedTaskSourceContext'
    | 'comment'
    | 'isArchived'
    | 'isUnread'
    | 'unreadSource'
    | 'isPinned'
    | 'sortOrder'
    | 'manualOrder'
    | 'workspaceStatus'
    | 'createdWithAgent'
    | 'pendingFirstAgentMessageRename'
    | 'firstAgentMessageRenameError'
    | 'lastActivityAt'
    | 'diffComments'
  >
> &
  WorkspaceAttachmentMutation & {
    addTags?: string[]
    removeTags?: string[]
    diffCommentChanges?: DiffCommentChanges
    /** Receives `archive_sleep_failed` when the archive flag was saved but the sleep was not. */
    onWarning?: (code: WorktreeArchiveWarningCode) => void
  }

export class RuntimeProjectGroupController {
  private readonly deletingFolders = new Set<string>()

  constructor(private readonly deps: RuntimeProjectGroupDependencies) {}

  listGroups(): ProjectGroup[] {
    return this.deps.getStore()?.getProjectGroups?.() ?? []
  }

  listFolderWorkspaces(): FolderWorkspace[] {
    return this.deps.getStore()?.getFolderWorkspaces?.() ?? []
  }

  /** What a client may list; `listGroups`/`listFolderWorkspaces` keep the full store. */
  listVisibleGroups(): ProjectGroup[] {
    return runtimeVisibleProjectGroups(this.deps.getStore())
  }

  listVisibleFolderWorkspaces(): FolderWorkspace[] {
    return runtimeVisibleFolderWorkspaces(this.deps.getStore())
  }

  async createGroup(input: {
    name: string
    parentPath?: string | null
    connectionId?: string | null
    parentGroupId?: string | null
    createdFrom?: ProjectGroup['createdFrom']
  }): Promise<ProjectGroup> {
    const store = this.deps.getStore()
    if (!store?.createProjectGroup) {
      throw new Error('runtime_unavailable')
    }
    const group = store.createProjectGroup({
      name: input.name,
      parentPath: input.parentPath ?? null,
      connectionId: input.connectionId ?? null,
      parentGroupId: input.parentGroupId ?? null,
      createdFrom: input.createdFrom ?? 'manual'
    })
    this.deps.notifyReposChanged()
    return group
  }

  async updateGroup(groupId: string, updates: ProjectGroupUpdate): Promise<ProjectGroup | null> {
    const store = this.deps.getStore()
    if (!store?.updateProjectGroup) {
      throw new Error('runtime_unavailable')
    }
    const updated = store.updateProjectGroup(groupId, updates)
    if (updated) {
      this.deps.notifyReposChanged()
    }
    return updated
  }

  async deleteGroup(
    groupId: string,
    options?: { expectedLedgers?: ExpectedLedgerRevision[]; removeContainedProjects?: boolean }
  ): Promise<{ deleted: boolean; ledgers?: DetachedLedgerRemoval[] }> {
    const store = this.deps.getStore()
    if (!store?.deleteProjectGroup) {
      throw new Error('runtime_unavailable')
    }
    const groupIds = new Set<string>([groupId])
    const pendingGroups = [groupId]
    while (pendingGroups.length) {
      const parent = pendingGroups.pop()!
      for (const child of this.listGroups()) {
        if (child.parentGroupId === parent && !groupIds.has(child.id)) {
          groupIds.add(child.id)
          pendingGroups.push(child.id)
        }
      }
    }
    const reposBefore = store
      .getRepos()
      .filter((repo) => repo.projectGroupId && groupIds.has(repo.projectGroupId))
    const operation = (): boolean => {
      if (options?.removeContainedProjects) {
        for (const repo of reposBefore) {
          store.removeProjectForHost?.(repo)
        }
      }
      return store.deleteProjectGroup!(groupId)
    }
    const removed = this.deps.withCatalogRemoval
      ? await this.deps.withCatalogRemoval(
          { projectGroupId: groupId, removeContainedProjects: options?.removeContainedProjects },
          options?.expectedLedgers,
          operation
        )
      : { result: operation(), ledgers: [] }
    const deleted = removed.result
    if (deleted) {
      if (options?.removeContainedProjects) {
        // Why: contained projects are dropped straight from the store here, so they never pass
        // through removeProject's invalidations and would leave authorized roots and worktree
        // caches pointing at forgotten checkouts.
        for (const repo of reposBefore) {
          this.deps.forgetTerminalTopology?.(repo.id)
          this.deps.invalidateWorktreeScan?.(repo.id)
        }
        this.deps.invalidateResolvedWorktrees?.()
        invalidateAuthorizedRootsCache()
      }
      this.deps.notifyReposChanged()
    }
    return {
      deleted,
      ...(deleted && removed.ledgers.length
        ? { ledgers: markDetachedLedgers(removed.ledgers) }
        : {})
    }
  }

  async moveProject(
    repoSelector: string,
    groupId: string | null,
    order?: number,
    connectionId?: string | null
  ): Promise<Repo> {
    const store = this.deps.getStore()
    if (!store?.moveProjectToGroup) {
      throw new Error('runtime_unavailable')
    }
    const repo = await this.deps.resolveRepo(repoSelector, connectionId)
    assertWslMoveRepoWritable(store, repo)
    const moved = store.moveProjectToGroup(repo, groupId, order)
    if (!moved) {
      throw new Error('repo_not_found')
    }
    this.deps.notifyReposChanged()
    return moved
  }

  async createFolderWorkspace(input: {
    projectGroupId: string
    name?: string
    folderPath?: string | null
    connectionId?: string | null
    creatorProvenance?: FolderWorkspace['creatorProvenance']
    linkedTask?: FolderWorkspace['linkedTask']
    linkedItems?: FolderWorkspace['linkedItems']
    linkedTaskSourceContext?: FolderWorkspace['linkedTaskSourceContext']
    createdWithAgent?: FolderWorkspace['createdWithAgent']
    pendingFirstAgentMessageRename?: boolean
  }): Promise<FolderWorkspace> {
    // Every refusal below comes before the store write, so it proves nothing was created.
    const store = this.deps.getStore()
    if (!store?.createFolderWorkspace) {
      throw new FolderWorkspaceCreateRefusedError('runtime_unavailable')
    }
    const projectGroups = store.getProjectGroups?.() ?? []
    const group = projectGroups.find((entry) => entry.id === input.projectGroupId)
    const folderPath =
      typeof input.folderPath === 'string' && input.folderPath.trim().length > 0
        ? input.folderPath
        : group?.parentPath
    if (!group || !folderPath) {
      throw new FolderWorkspaceCreateRefusedError('folder_workspace_project_group_not_found')
    }
    const status = await getFolderWorkspacePathStatusForPath({
      folderPath,
      projectGroupId: group.id,
      connectionId: input.connectionId ?? group.connectionId ?? null,
      projectGroups,
      repos: store.getRepos()
    })
    const pathRefusal = folderWorkspacePathRefusal(status)
    if (pathRefusal) {
      throw new FolderWorkspaceCreateRefusedError(pathRefusal)
    }
    const created = store.createFolderWorkspace({
      ...input,
      creatorProvenance: input.creatorProvenance ?? { kind: 'host' }
    })
    ensureFolderWorkspacePortBlock(store, created.id)
    const workspace = store.getFolderWorkspace?.(created.id) ?? created
    this.deps.notifyReposChanged()
    if (group.folderScripts?.setup.trim() && this.deps.provisionFolderSetup) {
      await startProjectGroupFolderSetup(
        group,
        workspace,
        this.deps.resolveFolderConnectionId(workspace),
        this.deps.provisionFolderSetup
      )
    }
    return workspace
  }

  async getFolderPathStatus(
    request: FolderWorkspacePathStatusRequest,
    includeArchiveReview = false
  ): Promise<FolderWorkspacePathStatus & { archiveReview?: GroupFolderArchivePreview }> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const status = await getFolderWorkspacePathStatus(store, request)
    if (!includeArchiveReview || request.scope !== 'folder-workspace') {
      return status
    }
    const archiveReview = this.getFolderArchiveReview(request.folderWorkspaceId, status.path)
    return archiveReview ? { ...status, archiveReview } : status
  }

  private getFolderArchiveReview(
    folderWorkspaceId: string,
    checkedPath: string
  ): GroupFolderArchivePreview | undefined {
    const workspace = this.listVisibleFolderWorkspaces().find(
      (entry) => entry.id === folderWorkspaceId
    )
    if (!workspace || workspace.folderPath !== checkedPath || !isRepoOnCatalogHost(workspace)) {
      return
    }
    const group = this.listVisibleGroups().find((entry) => entry.id === workspace.projectGroupId)
    const script = group?.folderScripts?.archive
    if (
      !group ||
      !isRepoOnCatalogHost(group) ||
      (script && !isQuirkyYamlFieldWithinLimit(script))
    ) {
      return
    }
    try {
      if (this.deps.resolveFolderConnectionId(workspace) !== null) {
        return
      }
    } catch {
      // A mixed-host group has no single execution owner.
      return
    }
    return {
      ...archiveCommandReview(script),
      folderArchiveReviewVersion: FOLDER_ARCHIVE_REVIEW_VERSION,
      target: {
        folderPath: workspace.folderPath,
        registeredAt: workspace.createdAt,
        projectGroupId: group.id
      }
    }
  }

  async updateFolderWorkspace(
    folderWorkspaceId: string,
    requested: FolderWorkspaceUpdates
  ): Promise<FolderWorkspace | null> {
    const store = this.deps.getStore()
    if (!store?.updateFolderWorkspace) {
      throw new Error('runtime_unavailable')
    }
    const { addTags, removeTags, onWarning, ...baseUpdates } = requested
    const existing = store.getFolderWorkspaces?.().find((entry) => entry.id === folderWorkspaceId)
    let updates: typeof baseUpdates & Pick<Partial<FolderWorkspace>, 'tags'> = baseUpdates
    if (addTags?.length || removeTags?.length) {
      if (!store.assignWorktreeTags) {
        throw new Error('runtime_unavailable')
      }
      updates = {
        ...updates,
        tags: store.assignWorktreeTags(existing?.tags, { add: addTags, remove: removeTags })
      }
    }
    if (
      existing &&
      isLocalWslMoveRow(existing) &&
      shouldDropWslMoveProjectUpdate(store, { folderWorkspaceId }, updates)
    ) {
      return existing
    }
    if (typeof updates.folderPath === 'string' && updates.folderPath.trim().length > 0) {
      const workspace = store
        .getFolderWorkspaces?.()
        .find((entry) => entry.id === folderWorkspaceId)
      if (!workspace) {
        return null
      }
      const projectGroups = store.getProjectGroups?.() ?? []
      const status = await getFolderWorkspacePathStatusForPath({
        folderPath: updates.folderPath,
        projectGroupId: workspace.projectGroupId,
        connectionId:
          workspace.connectionId ??
          projectGroups.find((entry) => entry.id === workspace.projectGroupId)?.connectionId ??
          null,
        projectGroups,
        repos: store.getRepos()
      })
      assertFolderWorkspacePathUsable(status)
    }
    // the store mutates the row `existing` points at, so read the prior flag first
    const wasArchived = existing?.isArchived === true
    const updated = store.updateFolderWorkspace(folderWorkspaceId, updates)
    if (updated) {
      this.deps.notifyReposChanged()
      if (updates.isArchived === true && !wasArchived) {
        // The flag is already saved, so a failed sleep is reported without undoing it.
        await this.deps
          .sleepFolderWorkspace(folderWorkspaceKey(folderWorkspaceId))
          .catch(() => onWarning?.('archive_sleep_failed'))
      }
    }
    return updated
  }

  async deleteFolderWorkspace(
    folderWorkspaceId: string,
    options: FolderRemovalOptions = {}
  ): Promise<{ deleted: boolean } & RemoveWorktreeResult> {
    if (this.deletingFolders.has(folderWorkspaceId)) {
      throw new Error('folder_workspace_delete_in_progress')
    }
    this.deletingFolders.add(folderWorkspaceId)
    try {
      return await this.removeFolderRegistration(folderWorkspaceId, options)
    } finally {
      this.deletingFolders.delete(folderWorkspaceId)
    }
  }

  private async removeFolderRegistration(
    folderWorkspaceId: string,
    options: Parameters<typeof archiveProjectGroupFolderWorkspace>[3]
  ): Promise<{ deleted: boolean } & RemoveWorktreeResult> {
    const store = this.deps.getStore()
    if (!store?.removeFolderWorkspace) {
      throw new Error('runtime_unavailable')
    }
    const worktreeId = folderWorkspaceKey(folderWorkspaceId)
    const assertSidebarCurrent = options.sidebarRemovalReceipt
      ? sidebarRemovalCurrent(store, worktreeId, options.sidebarRemovalReceipt)
      : undefined
    await assertSidebarCurrent?.()
    const workspace = store.getFolderWorkspaces?.().find((entry) => entry.id === folderWorkspaceId)
    const target = options.folderArchiveTarget
    if (target && !workspace) {
      throw new Error(FOLDER_ARCHIVE_REVIEW_CHANGED)
    }
    if (workspace && isLocalWslMoveRow(workspace)) {
      assertWslMoveProjectWritable(store, { folderWorkspaceId })
    }
    let archive: RemoveWorktreeResult = {}
    if (workspace) {
      assertWorkspaceNotHeldForRemoval(worktreeId)
      // Why: a mixed-host group has no single PTY target; forgetting the
      // workspace must still succeed, so skip the sweep instead of failing.
      let connectionId: string | null | undefined
      try {
        connectionId = this.deps.resolveFolderConnectionId(workspace)
      } catch (error) {
        console.warn(`[folder-workspace] skipping PTY teardown for ${worktreeId}:`, error)
      }
      const group = store
        .getProjectGroups?.()
        .find((entry) => entry.id === workspace.projectGroupId)
      const parentPath = group?.parentPath
      const command = group?.folderScripts?.archive.trim()
      const assertCurrent =
        target &&
        (() => {
          const current = store
            .getFolderWorkspaces?.()
            .find((entry) => entry.id === folderWorkspaceId)
          const currentGroup = store
            .getProjectGroups?.()
            .find((entry) => entry.id === target.projectGroupId)
          if (
            !current ||
            !currentGroup ||
            current.projectGroupId !== target.projectGroupId ||
            current.folderPath !== target.folderPath ||
            current.createdAt !== target.registeredAt ||
            currentGroup.parentPath !== parentPath ||
            currentGroup.folderScripts?.archive.trim() !== command ||
            !isRepoOnCatalogHost(current) ||
            !isRepoOnCatalogHost(currentGroup) ||
            this.deps.resolveFolderConnectionId(current) !== null
          ) {
            throw new Error(FOLDER_ARCHIVE_REVIEW_CHANGED)
          }
        })
      assertCurrent?.()
      archive = await archiveProjectGroupFolderWorkspace(
        group,
        workspace,
        connectionId,
        target ? { ...options, requireArchiveApproval: true } : options,
        async () => {
          await assertSidebarCurrent?.()
          assertCurrent?.()
          assertWorkspaceNotHeldForRemoval(worktreeId)
        }
      )
      assertCurrent?.()
      if (connectionId !== undefined) {
        await this.deps.teardownFolderWorkspacePtys(worktreeId, connectionId)
      }
      await assertSidebarCurrent?.()
      assertCurrent?.()
      assertWorkspaceNotHeldForRemoval(worktreeId)
      await removeFolderWorkspaceSetupRunner(worktreeId)
      await assertSidebarCurrent?.()
      assertCurrent?.()
      assertWorkspaceNotHeldForRemoval(worktreeId)
      this.deps.cleanupRemovedFolderWorkspaceState(worktreeId)
    }
    const deleted = store.removeFolderWorkspace(folderWorkspaceId)
    if (deleted) {
      this.deps.notifyReposChanged()
    }
    return { deleted, ...archive }
  }
}
