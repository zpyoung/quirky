import type { WorkspaceAttachmentMutation } from '../../shared/workspace-attachment-mutation'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { DiffCommentChanges } from '../../shared/diff-comment-changes'
import type { ProjectGroup, ProjectGroupUpdate } from '../../shared/project-group-types'
import type { Repo } from '../../shared/repo-types'
import type { RuntimeRepoSelector } from './runtime-repo-selector'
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
import { assignedTagFields } from './assigned-tag-fields'
import type { WorktreeTagMutation } from '../../shared/worktree-tags/worktree-tag-types'
import { assertWorkspaceCreateTags, workspaceCreateTagFields } from '../workspace-create-tags'
import {
  runtimeVisibleFolderWorkspaces,
  runtimeVisibleProjectGroups
} from './runtime-visible-catalog'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import { ensureFolderWorkspacePortBlock } from '../ports/workspace-port-block-assignment'
import { invalidateAuthorizedRootsCache } from '../ipc/registered-worktree-roots-cache'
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
import { removeFolderWorkspaceSetupRunner } from '../folder-workspace-hooks'
import type { RemoveWorktreeResult } from '../../shared/worktree/create-types'
import { PROJECT_TERMINAL_STOP_BUDGET_MS, teardownStops } from './owned-session-teardown-policy'

type RuntimeProjectGroupDependencies = {
  getStore: () => RuntimeStore | null
  // `connectionId` narrows twins by their SSH target; undefined keeps the plain selector.
  resolveRepo: (selector: RuntimeRepoSelector, connectionId?: string | null) => Promise<Repo>
  notifyReposChanged: () => void
  forgetTerminalTopology?: (repoId: string) => void
  invalidateResolvedWorktrees?: () => void
  invalidateWorktreeScan?: (repoId: string) => void
  withCatalogRemoval?: LedgerCatalogRemoval
  resolveFolderConnectionId: (workspace: FolderWorkspace) => string | null
  teardownFolderWorkspacePtys: (worktreeId: string, connectionId: string | null) => Promise<void>
  cleanupRemovedFolderWorkspaceState: (worktreeId: string) => void
  /** Optional so test doubles and older wiring keep removing without it. */
  stopProjectTerminals?: (
    repo: Repo,
    options: { deadline: number; closeStructuredSessions: boolean }
  ) => Promise<unknown>
  sleepFolderWorkspace: (worktreeId: string) => Promise<unknown>
  provisionFolderSetup?: FolderSetupProvision
}

/** `connectionId` is undefined when a mixed-host group leaves no single PTY target. */
type FolderWorkspaceTeardownTarget = {
  worktreeId: string
  connectionId: string | null | undefined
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
  WorkspaceAttachmentMutation &
  WorktreeTagMutation & {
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

  async updateGroup(
    groupId: string,
    requested: Omit<ProjectGroupUpdate, 'tags'> & WorktreeTagMutation
  ): Promise<ProjectGroup | null> {
    const store = this.deps.getStore()
    if (!store?.updateProjectGroup) {
      throw new Error('runtime_unavailable')
    }
    const { addTags, removeTags, ...updates } = requested
    const existing = store.getProjectGroups?.().find((group) => group.id === groupId)
    // Why before assigning: a tag aimed at a removed group must not join the catalog.
    if (!existing && (addTags || removeTags)) {
      return null
    }
    const updated = store.updateProjectGroup(groupId, {
      ...updates,
      ...assignedTagFields(store, existing?.tags, { addTags, removeTags })
    })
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
    let removedFolders: FolderWorkspaceTeardownTarget[] = []
    const operation = (): boolean => {
      // Why before the removal: connections are inferred from the group and repo rows it drops.
      removedFolders = this.listFolderWorkspaces()
        .filter((workspace) => groupIds.has(workspace.projectGroupId))
        .map((workspace) => this.folderTeardownTarget(workspace))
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
      // Why only now: a ledger conflict can still refuse the delete, which must stop nothing.
      // Why at once: each stop has its own budget, and together they must fit the client's timeout.
      await Promise.all([
        ...removedFolders.map((folder) => this.tearDownDeletedGroupFolder(folder)),
        ...(options?.removeContainedProjects
          ? reposBefore.map((repo) => this.stopDeletedGroupProject(repo))
          : [])
      ])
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

  private async tearDownDeletedGroupFolder(folder: FolderWorkspaceTeardownTarget): Promise<void> {
    await this.tearDownFolderWorkspace(folder).catch((error: unknown) => {
      console.warn(`[folder-workspace] teardown failed for ${folder.worktreeId}:`, error)
    })
  }

  private async stopDeletedGroupProject(repo: Repo): Promise<void> {
    await this.deps
      .stopProjectTerminals?.(repo, {
        deadline: Date.now() + PROJECT_TERMINAL_STOP_BUDGET_MS,
        closeStructuredSessions: teardownStops('project-removal', 'structured-chat')
      })
      .catch((error: unknown) => {
        console.warn('[runtime] failed to stop project terminals on group removal', error)
      })
  }

  async moveProject(
    repoSelector: RuntimeRepoSelector,
    groupId: string | null,
    order?: number,
    connectionId?: string | null
  ): Promise<Repo> {
    const store = this.deps.getStore()
    if (!store?.moveProjectToGroup) {
      throw new Error('runtime_unavailable')
    }
    const repo = await this.deps.resolveRepo(repoSelector, connectionId)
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
    tags?: string[]
    linkedTaskSourceContext?: FolderWorkspace['linkedTaskSourceContext']
    createdWithAgent?: FolderWorkspace['createdWithAgent']
    pendingFirstAgentMessageRename?: boolean
  }): Promise<FolderWorkspace> {
    // Every refusal below comes before the store write, so it proves nothing was created.
    const store = this.deps.getStore()
    if (!store?.createFolderWorkspace) {
      throw new FolderWorkspaceCreateRefusedError('runtime_unavailable')
    }
    assertWorkspaceCreateTags(store, input.tags)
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
    const { tags, ...fields } = input
    const created = store.createFolderWorkspace({
      ...fields,
      ...workspaceCreateTagFields(store, tags),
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
    request: FolderWorkspacePathStatusRequest
  ): Promise<FolderWorkspacePathStatus> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    return getFolderWorkspacePathStatus(store, request)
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
    const updates = {
      ...baseUpdates,
      ...assignedTagFields(store, existing?.tags, { addTags, removeTags })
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
    options: Parameters<typeof archiveProjectGroupFolderWorkspace>[3] = {}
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
    const workspace = store.getFolderWorkspaces?.().find((entry) => entry.id === folderWorkspaceId)

    let archive: RemoveWorktreeResult = {}
    if (workspace) {
      const target = this.folderTeardownTarget(workspace)
      const group = store
        .getProjectGroups?.()
        .find((entry) => entry.id === workspace.projectGroupId)
      archive = await archiveProjectGroupFolderWorkspace(
        group,
        workspace,
        target.connectionId,
        options
      )
      await this.tearDownFolderWorkspace(target)
    }
    const deleted = store.removeFolderWorkspace(folderWorkspaceId)
    if (deleted) {
      this.deps.notifyReposChanged()
    }
    return { deleted, ...archive }
  }

  private folderTeardownTarget(workspace: FolderWorkspace): FolderWorkspaceTeardownTarget {
    const worktreeId = folderWorkspaceKey(workspace.id)
    // Why: a mixed-host group has no single PTY target; forgetting the
    // workspace must still succeed, so skip the sweep instead of failing.
    try {
      return { worktreeId, connectionId: this.deps.resolveFolderConnectionId(workspace) }
    } catch (error) {
      console.warn(`[folder-workspace] skipping PTY teardown for ${worktreeId}:`, error)
      return { worktreeId, connectionId: undefined }
    }
  }

  private async tearDownFolderWorkspace({
    worktreeId,
    connectionId
  }: FolderWorkspaceTeardownTarget): Promise<void> {
    if (connectionId !== undefined) {
      await this.deps.teardownFolderWorkspacePtys(worktreeId, connectionId)
    }
    this.deps.cleanupRemovedFolderWorkspaceState(worktreeId)
    await removeFolderWorkspaceSetupRunner(worktreeId)
  }
}
