import { createHmac, randomBytes } from 'node:crypto'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '../shared/execution-host'
import { isFolderRepo } from '../shared/repo-kind'
import { parseWorkspaceKey } from '../shared/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../shared/worktree/id'
import {
  SIDEBAR_REMOVAL_CHANGED,
  type SidebarRemovalReview
} from '../shared/rpc-contract/sidebar-removal-review'
import { inferFolderWorkspacePathConnection } from './project-groups/folder-workspace-path-status'
import { directoryIdentity, readWorktreeCheckoutIdentity } from './worktree-checkout-identity'
import { resolveWorktreeRemovalMetadata } from './worktree-removal-repo-owner'
import {
  assertWorkspaceNotHeldForRemoval,
  readWorkspaceCleanupHold
} from './workspace-cleanup-holds'
import type { RuntimeStore } from './runtime/runtime-store-contract'
import {
  runtimeVisibleFolderWorkspaces,
  runtimeVisibleProjectGroups,
  runtimeVisibleRepos
} from './runtime/runtime-visible-catalog'

const key = randomBytes(32)

type ReviewStore = Pick<
  RuntimeStore,
  'getRepos' | 'getFolderWorkspaces' | 'getProjectGroups' | 'getWorktreeMeta' | 'getSshTargets'
>

function identity(store: ReviewStore, workspaceId: string) {
  const workspace = parseWorkspaceKey(workspaceId)
  if (workspace?.type === 'folder') {
    const folders = runtimeVisibleFolderWorkspaces(store).filter(
      (row) => row.id === workspace.folderWorkspaceId
    )
    const folder = folders[0]
    if (folders.length !== 1 || !folder || !isRepoOnCatalogHost(folder)) {
      return
    }
    const groups = runtimeVisibleProjectGroups(store)
    const owners = groups.filter((row) => row.id === folder.projectGroupId)
    const group = owners[0]
    if (
      owners.length !== 1 ||
      !group ||
      !isRepoOnCatalogHost(group) ||
      inferFolderWorkspacePathConnection({
        folderPath: folder.folderPath,
        projectGroupId: group.id,
        connectionId: folder.connectionId ?? group.connectionId ?? null,
        projectGroups: groups,
        repos: runtimeVisibleRepos(store)
      }).kind !== 'local'
    ) {
      return
    }
    return {
      path: folder.folderPath,
      git: false,
      registration: JSON.stringify([group.id, group.parentPath, folder.createdAt])
    }
  }
  const split = splitWorktreeIdForFilesystem(workspaceId)
  if (!split) {
    return
  }
  const matches = runtimeVisibleRepos(store).filter(
    (row) => row.id === split.repoId && isRepoOnCatalogHost(row)
  )
  const repo = matches[0]
  if (matches.length !== 1 || !repo) {
    return
  }
  const meta = resolveWorktreeRemovalMetadata(store, repo.id, workspaceId, LOCAL_EXECUTION_HOST_ID)
  const folder = isFolderRepo(repo)
  if (folder && !meta) {
    return
  }
  return {
    path: folder ? repo.path : split.worktreePath,
    git: !folder,
    registration: JSON.stringify([repo.path, repo.addedAt, meta?.instanceId, meta?.createdAt])
  }
}

async function currentReceipt(
  store: ReviewStore,
  workspaceId: string
): Promise<string | undefined> {
  const owner = identity(store, workspaceId)
  if (!owner) {
    return
  }
  const checkout = owner.git
    ? await readWorktreeCheckoutIdentity(owner.path)
    : await directoryIdentity(owner.path)
  const current = identity(store, workspaceId)
  if (
    !checkout ||
    current?.path !== owner.path ||
    current.git !== owner.git ||
    current.registration !== owner.registration
  ) {
    return
  }
  return createHmac('sha256', key)
    .update(JSON.stringify([workspaceId, owner.path, owner.git, owner.registration, checkout]))
    .digest('hex')
}

export async function previewSidebarRemoval(
  store: ReviewStore,
  workspaceId: string
): Promise<SidebarRemovalReview> {
  const receipt = await currentReceipt(store, workspaceId).catch(() => undefined)
  if (!receipt) {
    return { status: 'unavailable' }
  }
  return readWorkspaceCleanupHold(workspaceId) ? { status: 'held' } : { status: 'clear', receipt }
}

export function sidebarRemovalCurrent(store: ReviewStore, workspaceId: string, receipt: string) {
  return async () => {
    assertWorkspaceNotHeldForRemoval(workspaceId)
    if ((await currentReceipt(store, workspaceId).catch(() => undefined)) !== receipt) {
      throw new Error(SIDEBAR_REMOVAL_CHANGED)
    }
    assertWorkspaceNotHeldForRemoval(workspaceId)
  }
}
