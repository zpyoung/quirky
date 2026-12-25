import { parseExecutionHostId, type ExecutionHostId } from '../../../shared/execution-host'
import { withoutAvatarHomeFolders } from '../../../shared/avatar/avatar-home-paths'
import { folderWorkspaceToWorktree } from '../../../shared/folder-workspace-worktree'
import { worktreeKeysWaiting } from '../../../shared/needs-you/needs-you-types'
import type { RuntimeListingHostScope } from '../../../shared/runtime-listing-host-scope'
import type {
  RuntimeWorktreeListResult,
  RuntimeWorktreeRecord
} from '../../../shared/runtime-worktree-contracts'
import {
  buildInheritedTagIndex,
  inheritedTagFields
} from '../../../shared/worktree-tags/inherited-tags'
import { getWorkspaceAttachments } from '../../../shared/workspace-attachments'
import type {
  WorkspaceViewSummary,
  WorkspaceViewWorktreesResult
} from '../../../shared/workspace-view/workspace-view-listing'
import { getNeedsYouLedger } from '../../needs-you/needs-you-ledger'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { DEFAULT_WORKTREE_LIST_LIMIT } from '../quirky-runtime-postlude'
import { withoutWorktreeLineage } from '../runtime-worktree-path-identity'
import { buildWorktreeListingPage } from '../worktree-listing-host-scope'
import { selectWorkspaceViewRows } from './workspace-view-rows'

export type WorkspaceViewWorktreesRuntime = Pick<
  QuirkyRuntimeService,
  | 'listManagedWorktrees'
  | 'getWorktreePs'
  | 'listVisibleFolderWorkspaces'
  | 'listProjectGroups'
  | 'listVisibleRepos'
  | 'getGitHubPRCache'
  | 'getWorkspaceSessionForHost'
>

/**
 * One page of a view's rows. Its scope names only hosts the view shows, a paired server among them
 * as not covered. A host whose listing answered counts as covered even when the view matches none
 * of its rows, so an empty view does not read as a gap.
 */
function buildWorkspaceViewPage(
  rows: readonly RuntimeWorktreeRecord[],
  limit: number,
  listed: RuntimeListingHostScope | undefined,
  options: { visibleHostIds: readonly ExecutionHostId[] | null; isRepoScoped: boolean }
): RuntimeWorktreeListResult {
  const { visibleHostIds, isRepoScoped } = options
  const isShown = (hostId: ExecutionHostId): boolean =>
    visibleHostIds === null || visibleHostIds.includes(hostId)
  const pairedServerIds = isRepoScoped
    ? []
    : (visibleHostIds ?? []).filter((hostId) => parseExecutionHostId(hostId)?.kind === 'runtime')
  const page = buildWorktreeListingPage(rows, limit, [
    ...(listed?.omittedHostIds ?? []).filter(isShown),
    ...pairedServerIds
  ])
  const { hostIds, omittedHostIds } = page.hostScope
  const unmatched = (listed?.hostIds ?? []).filter(
    (hostId) => isShown(hostId) && !omittedHostIds.includes(hostId)
  )
  return {
    ...page,
    hostScope: { hostIds: [...new Set([...hostIds, ...unmatched])].sort(), omittedHostIds }
  }
}

/** Reads a view's workspaces on this host. Nothing is selected, moved or saved. */
export async function listWorkspaceViewWorktrees(
  runtime: WorkspaceViewWorktreesRuntime,
  view: WorkspaceViewSummary,
  options: { repo?: string; limit?: number; sourceDefaultsSupported: boolean }
): Promise<WorkspaceViewWorktreesResult> {
  const { repo, limit = DEFAULT_WORKTREE_LIST_LIMIT, sourceDefaultsSupported } = options
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error('invalid_limit')
  }
  const git = await runtime.listManagedWorktrees(
    repo,
    Number.MAX_SAFE_INTEGER,
    sourceDefaultsSupported
  )
  const { worktrees: psRows } = await runtime.getWorktreePs(
    Number.MAX_SAFE_INTEGER,
    sourceDefaultsSupported
  )
  const psRowIds = new Set(psRows.map((row) => row.worktreeId))
  const repos = runtime.listVisibleRepos()
  const inheritedTags = buildInheritedTagIndex(repos, runtime.listProjectGroups())
  const folders: RuntimeWorktreeRecord[] = repo
    ? []
    : withoutAvatarHomeFolders(runtime.listVisibleFolderWorkspaces())
        .map((folder) => withoutWorktreeLineage(folderWorkspaceToWorktree(folder)))
        // ps leaves out a folder workspace whose project folder is gone, as the sidebar does.
        .filter((folder) => psRowIds.has(folder.id))
        .map((folder) => ({
          ...folder,
          ...inheritedTagFields(inheritedTags.inheritedByWorktree(folder)),
          linkedItems: getWorkspaceAttachments(folder)
        }))
  const waitingItems = view.kind === 'needs-you' ? getNeedsYouLedger()?.snapshot() : undefined
  const rows = selectWorkspaceViewRows(view, {
    worktrees: [...git.worktrees, ...folders],
    psRows,
    repos,
    prCache: runtime.getGitHubPRCache(),
    waitingWorktreeIds: waitingItems ? worktreeKeysWaiting(waitingItems) : null,
    askingWorktreeIds: worktreeKeysWaiting(
      waitingItems?.filter((item) => item.source.kind === 'ask') ?? []
    ),
    visitStampsOf: (hostId) =>
      runtime.getWorkspaceSessionForHost(hostId)?.lastVisitedAtByWorktreeId,
    now: Date.now()
  })
  return {
    ...buildWorkspaceViewPage(rows, limit, git.hostScope, {
      visibleHostIds: view.filters.visibleHostIds,
      isRepoScoped: repo !== undefined
    }),
    view
  }
}
