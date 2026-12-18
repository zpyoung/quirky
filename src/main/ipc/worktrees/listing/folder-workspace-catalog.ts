import { createHash } from 'node:crypto'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree, DetectedWorktree } from '../../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { Store } from '../../../persistence/loading-store/store'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-meta-write-normalization'
import { isWslMoveRepoBlocked } from '../../../persistence/moving-wsl-projects/wsl-move-background-backoff'
import { getRepoExecutionHostId } from '../../../../shared/execution-host'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForHost,
  readWorktreeMetaForHost
} from '../../../persistence/host-qualified-worktree-meta'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources
} from '../../../../shared/worktree/visibility-sources'
import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/configured-worktree-base-path'
import {
  toDetectedWorktree,
  applyMetadataFallbackVisibility
} from '../../../../shared/worktree/ownership'
import { projectWorktreeLineageWithHostPeers } from '../../../worktree-lineage-host-peers'
import { getProjectHostSetupMetaUpdates } from './worktree-discovery-metadata'
import {
  getFolderWorkspaceInstanceIdentity,
  getFolderWorkspaceRootId,
  isFolderWorkspaceIdForRepo,
  mergeFolderWorkspace
} from '../folder-workspace-model'
import { sharedWorkerRouter } from '../../../local-modules/worker-router'
import {
  folderWorkspaceOrderService,
  orderFolderWorkspacesInstalled,
  orderFolderWorkspacesRouted
} from '../../../local-modules/services/folder-workspace-order-service'

// A project a WSL move is taking still lists, with its repairs projected in memory only.
function folderMetaWriter(
  store: Store,
  repo: Repo
): (worktreeId: string, updates: Partial<WorktreeMeta>) => WorktreeMeta {
  if (!isWslMoveRepoBlocked(repo)) {
    return (worktreeId, updates) =>
      store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), updates)
  }
  return (worktreeId, updates) => {
    const existing = store.getWorktreeMeta(worktreeId)
    // Nothing persists, so a minted root id would change on every listing; derive it instead.
    const instanceId =
      existing?.instanceId ??
      (worktreeId === getFolderWorkspaceRootId(repo)
        ? createHash('sha256').update(worktreeId).digest('hex').slice(0, 32)
        : getFolderWorkspaceInstanceIdentity(repo, worktreeId))
    return mergeWorktreeMetaForWrite(existing, { ...updates, instanceId })
  }
}

/** Folder workspaces in store order, with ownership repairs applied; ordering is left to the caller. */
function collectFolderWorkspaces(store: Store, repo: Repo): Worktree[] {
  const writeMeta = folderMetaWriter(store, repo)
  const rootId = getFolderWorkspaceRootId(repo)
  const allMeta = store.getAllWorktreeMeta()
  const ids = Object.keys(allMeta).filter((worktreeId) =>
    isFolderWorkspaceIdForRepo(repo, worktreeId)
  )
  if (!ids.includes(rootId)) {
    ids.unshift(rootId)
  }

  return ids.map((worktreeId) => {
    const existing = allMeta[worktreeId]
    const ownershipUpdates = getProjectHostSetupMetaUpdates(store, repo, existing)
    const meta =
      existing?.instanceId && Object.keys(ownershipUpdates).length === 0
        ? existing
        : writeMeta(worktreeId, {
            instanceId:
              existing?.instanceId ?? getFolderWorkspaceInstanceIdentity(repo, worktreeId),
            ...ownershipUpdates,
            ...(existing ? {} : { displayName: repo.displayName, lastActivityAt: Date.now() })
          })
    return mergeFolderWorkspace(repo, worktreeId, meta)
  })
}

export function listFolderWorkspaces(store: Store, repo: Repo): Worktree[] {
  const rootId = getFolderWorkspaceRootId(repo)
  return collectFolderWorkspaces(store, repo).sort((a, b) => {
    if (a.id === rootId) {
      return -1
    }
    if (b.id === rootId) {
      return 1
    }
    return (b.createdAt ?? b.lastActivityAt) - (a.createdAt ?? a.lastActivityAt)
  })
}

/**
 * Same listing as `listFolderWorkspaces`, ordered by the folder-order service when a worker
 * generation serves it. Store reads and repairs stay synchronous and in this process; a
 * malformed or failed ordering falls back to the installed sort.
 */
export async function listFolderWorkspacesRouted(store: Store, repo: Repo): Promise<Worktree[]> {
  if (!sharedWorkerRouter().hasActiveService(folderWorkspaceOrderService)) {
    return listFolderWorkspaces(store, repo)
  }
  const rows = collectFolderWorkspaces(store, repo)
  const input = {
    rootId: getFolderWorkspaceRootId(repo),
    rows: rows.map(({ id, createdAt, lastActivityAt }) => ({ id, createdAt, lastActivityAt }))
  }
  const { order } = await orderFolderWorkspacesRouted(input)
  const isPermutation =
    order.length === rows.length &&
    new Set(order).size === rows.length &&
    order.every((index) => index < rows.length)
  return (isPermutation ? order : orderFolderWorkspacesInstalled(input).order).map(
    (index) => rows[index]
  )
}

export function buildFolderDetectedWorktrees(store: Store, repo: Repo): DetectedWorktree[] {
  return detectFolderWorktrees(store, repo, listFolderWorkspaces(store, repo))
}

export async function buildFolderDetectedWorktreesRouted(
  store: Store,
  repo: Repo
): Promise<DetectedWorktree[]> {
  return detectFolderWorktrees(store, repo, await listFolderWorkspacesRouted(store, repo))
}

function detectFolderWorktrees(
  store: Store,
  repo: Repo,
  worktrees: Worktree[]
): DetectedWorktree[] {
  const settings = store.getSettings()
  const worktreeVisibilitySourceMatcher = createWorktreeVisibilitySourceMatcher(
    [repo.path, ...worktrees.map((worktree) => worktree.path)],
    resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
    resolveConfiguredWorktreeBasePaths(repo)
  )
  return worktrees.map((worktree) =>
    toDetectedWorktree({
      repo,
      worktree,
      meta: store.getWorktreeMeta(worktree.id),
      settings,
      knownQuirkyLayouts: [],
      isLegacyRepoForVisibility: true,
      worktreeVisibilitySourceMatcher
    })
  )
}

export function listVisibleFolderWorkspaces(store: Store, repo: Repo): Worktree[] {
  return repairVisibleFolderWorkspaces(store, repo, buildFolderDetectedWorktrees(store, repo))
}

export async function listVisibleFolderWorkspacesRouted(
  store: Store,
  repo: Repo
): Promise<Worktree[]> {
  return repairVisibleFolderWorkspaces(
    store,
    repo,
    await buildFolderDetectedWorktreesRouted(store, repo)
  )
}

function repairVisibleFolderWorkspaces(
  store: Store,
  repo: Repo,
  detected: DetectedWorktree[]
): Worktree[] {
  const writeMeta = folderMetaWriter(store, repo)
  return detected
    .filter((worktree) => worktree.visible)
    .map((worktree) => {
      const meta = store.getWorktreeMeta(worktree.id)
      const ownershipUpdates = getProjectHostSetupMetaUpdates(store, repo, meta)
      const repairedMeta =
        meta && Object.keys(ownershipUpdates).length === 0
          ? meta
          : writeMeta(worktree.id, ownershipUpdates)
      return mergeFolderWorkspace(repo, worktree.id, repairedMeta)
    })
}

export function buildDisconnectedDetectedWorktrees(
  store: Store,
  repo: Repo,
  worktrees: Worktree[],
  options: { hostMeta?: Record<string, WorktreeMeta> } = {}
): DetectedWorktree[] {
  const settings = store.getSettings()
  const hostId = getRepoExecutionHostId(repo)
  const hostMeta = options.hostMeta ?? readAllWorktreeMetaForHost(store, hostId)
  const worktreeVisibilitySourceMatcher = createWorktreeVisibilitySourceMatcher(
    [repo.path, ...worktrees.map((worktree) => worktree.path)],
    resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
    resolveConfiguredWorktreeBasePaths(repo)
  )
  const detected = worktrees.map((worktree) => {
    const meta = readWorktreeMetaForHost(store, worktree.id, hostId) ?? hostMeta[worktree.id]
    const detected = toDetectedWorktree({
      repo,
      worktree,
      meta,
      settings,
      knownQuirkyLayouts: [],
      isLegacyRepoForVisibility: true,
      worktreeVisibilitySourceMatcher
    })
    return applyMetadataFallbackVisibility(detected)
  })
  return projectWorktreeLineageWithHostPeers(store, repo, detected)
}
