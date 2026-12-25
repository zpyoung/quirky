import { randomUUID } from 'node:crypto'
import { getRepoExecutionHostId } from '../../shared/execution-host'
import { getProjectHostSetupWorktreeMeta } from '../../shared/project-host-setup-lookup'
import type { GitWorktreeInfo, GitPushTarget, Worktree } from '../../shared/worktree/types'
import type { Repo } from '../../shared/repo-types'
import type { CreateWorktreeArgs } from '../../shared/worktree/create-types'
import type { TuiAgent } from '../../shared/tui-agent'
import { resolveWorktreeIncludePaths } from '../git/worktree-include-file'
import { formatWorktreeIncludeCopyWarning } from '../ipc/worktree-include-copy-budget'
import { getWorktreeCreationLayout } from '../ipc/worktree-logic'
import { mergeWorktree } from '../ipc/worktree-metadata-merge'
import { resolveWorktreeCreateDisplayNameMeta } from '../ipc/worktree-display-name'
import {
  createWorktreeCopiedPaths,
  createWorktreeLinkedPaths,
  createWorktreeSharedPaths
} from '../ipc/worktree-symlinks'
import { resolveWorktreeSharedDirectories } from '../git/worktree-shared-directories'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { RemoteTrackingBase } from './runtime-remote-fetch-controller'
import type { RuntimeStore } from './runtime-store-contract'
import { attributedSparsePresetId } from '../ipc/sparse-preset-attribution'
import type { WorktreeCreateTimingRecorder } from '../worktree-create-timing'
import { hostWorktreeTargetForRepo } from '../persistence/host-qualified-worktree-meta'
import { workspaceCreateTagFields } from '../workspace-create-tags'
import {
  ensureWorktreePortBlock,
  isPortRangeExhausted
} from '../ports/workspace-port-block-assignment'

export async function materializeRuntimeLocalWorktree<T>(args: {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  store: RuntimeStore
  settings: Parameters<typeof getWorktreeCreationLayout>[1]
  created: GitWorktreeInfo
  remoteTrackingBase: RemoteTrackingBase | null
  sparseDirectories: string[]
  configuredPushTarget?: GitPushTarget
  checkoutExistingBranch: boolean
  baseBranch: string
  branchName: string
  effectiveRequestedName: string
  requestedDisplayName?: string
  displayNameKind: CreateWorktreeArgs['displayNameKind']
  effectiveSanitizedName: string
  effectiveCreatedWithAgent?: TuiAgent
  onMetadataPersisted: (worktree: Worktree) => T
  timing: WorktreeCreateTimingRecorder
}): Promise<{
  worktree: Worktree
  metadataResult: T
  includeCopyWarning?: string
  portRangeExhausted?: true
}> {
  const {
    request,
    repo,
    store,
    settings,
    created,
    remoteTrackingBase,
    sparseDirectories,
    configuredPushTarget,
    checkoutExistingBranch,
    baseBranch,
    branchName,
    effectiveRequestedName,
    requestedDisplayName,
    displayNameKind,
    effectiveSanitizedName,
    effectiveCreatedWithAgent,
    timing
  } = args
  const worktreeId = `${repo.id}::${created.path}`
  const now = Date.now()
  const metadataBaseRef = request.compareBaseRef ?? remoteTrackingBase?.ref ?? baseBranch
  const displayNameMeta = resolveWorktreeCreateDisplayNameMeta(
    requestedDisplayName,
    branchName,
    displayNameKind,
    { requestedName: effectiveRequestedName, sanitizedName: effectiveSanitizedName }
  )
  const meta = timing.timeSync('persist_metadata', () =>
    store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
      instanceId: request.instanceId ?? randomUUID(),
      ...getProjectHostSetupWorktreeMeta(store.getProjectHostSetups?.() ?? [], repo),
      lastActivityAt: now,
      createdAt: now,
      quirkyCreatedAt: now,
      quirkyCreationSource: 'runtime',
      quirkyCreationWorkspaceLayout: getWorktreeCreationLayout(repo, settings),
      ...displayNameMeta,
      baseRef: metadataBaseRef,
      ...(checkoutExistingBranch || request.branchIntent === 'reuse'
        ? { preserveBranchOnDelete: true }
        : {}),
      ...(configuredPushTarget ? { pushTarget: configuredPushTarget } : {}),
      ...(sparseDirectories.length > 0
        ? {
            sparseDirectories,
            sparseBaseRef: metadataBaseRef,
            sparsePresetId: attributedSparsePresetId(
              () => store.getSparsePresets?.(repo.id) ?? [],
              repo.id,
              request.sparseCheckout?.presetId,
              sparseDirectories
            )
          }
        : {}),
      ...(request.linkedIssue !== undefined ? { linkedIssue: request.linkedIssue } : {}),
      ...(request.linkedPR !== undefined ? { linkedPR: request.linkedPR } : {}),
      ...(request.linkedLinearIssue !== undefined
        ? { linkedLinearIssue: request.linkedLinearIssue }
        : {}),
      ...(request.linkedLinearIssueWorkspaceId !== undefined
        ? { linkedLinearIssueWorkspaceId: request.linkedLinearIssueWorkspaceId }
        : {}),
      ...(request.linkedLinearIssueOrganizationUrlKey !== undefined
        ? { linkedLinearIssueOrganizationUrlKey: request.linkedLinearIssueOrganizationUrlKey }
        : {}),
      ...(request.linkedGitLabIssue !== undefined
        ? { linkedGitLabIssue: request.linkedGitLabIssue }
        : {}),
      ...(request.linkedGitLabMR !== undefined ? { linkedGitLabMR: request.linkedGitLabMR } : {}),
      ...(request.linkedWorkItem !== undefined ? { linkedWorkItem: request.linkedWorkItem } : {}),
      ...(request.linkedItems !== undefined ? { linkedItems: request.linkedItems } : {}),
      ...workspaceCreateTagFields(store, request.tags),
      ...(request.linkedTaskSourceContext !== undefined
        ? { linkedTaskSourceContext: request.linkedTaskSourceContext }
        : {}),
      ...(effectiveCreatedWithAgent ? { createdWithAgent: effectiveCreatedWithAgent } : {}),
      ...(request.pendingFirstAgentMessageRename === true && effectiveCreatedWithAgent
        ? { pendingFirstAgentMessageRename: true }
        : {}),
      ...(request.automationProvenance
        ? { automationProvenance: request.automationProvenance }
        : {}),
      ...(request.cliProvenance ? { cliProvenance: request.cliProvenance } : {}),
      creatorProvenance: request.creatorProvenance ?? { kind: 'host' },
      ...(request.comment !== undefined ? { comment: request.comment } : {}),
      ...(request.manualOrder !== undefined ? { manualOrder: request.manualOrder } : {}),
      ...(request.workspaceStatus !== undefined ? { workspaceStatus: request.workspaceStatus } : {})
    })
  )
  const portBlock = ensureWorktreePortBlock(store, hostWorktreeTargetForRepo(worktreeId, repo))
  const portRangeExhausted = portBlock === null && isPortRangeExhausted(store)
  const worktree = {
    ...mergeWorktree(repo.id, created, portBlock ? { ...meta, portBlock } : meta),
    hostId: meta.hostId ?? getRepoExecutionHostId(repo)
  }
  const metadataResult = args.onMetadataPersisted(worktree)
  const exhaustion = portRangeExhausted ? { portRangeExhausted: true as const } : {}
  if (request.bare) {
    return { worktree, metadataResult, ...exhaustion }
  }

  const { copiesLinkedPaths = false } = request
  if (!copiesLinkedPaths && (repo.symlinkPaths ?? []).length > 0) {
    await timing.time('create_symlinks', () =>
      createWorktreeLinkedPaths(repo.path, created.path, repo.symlinkPaths ?? [])
    )
  }
  // These discoveries are read-only; overlap them, but keep the shared-path
  // mutation ahead of include copies below.
  const [sharedDirectories, includePaths] = await Promise.all([
    timing.time('resolve_shared_directories', () => resolveWorktreeSharedDirectories(repo.path)),
    timing.time('resolve_worktreeinclude', () => resolveWorktreeIncludePaths(repo.path))
  ])
  const worktreeIncludePaths = copiesLinkedPaths
    ? [...new Set([...(repo.symlinkPaths ?? []), ...sharedDirectories, ...includePaths])]
    : includePaths
  if (!copiesLinkedPaths && sharedDirectories.length > 0) {
    await timing.time('create_shared_directories', () =>
      createWorktreeSharedPaths(repo.path, created.path, sharedDirectories)
    )
  }
  if (worktreeIncludePaths.length === 0) {
    return { worktree, metadataResult, ...exhaustion }
  }
  const skippedIncludePaths = await timing.time('copy_worktreeinclude', () =>
    createWorktreeCopiedPaths(repo.path, created.path, worktreeIncludePaths)
  )
  const includeCopyWarning =
    copiesLinkedPaths && skippedIncludePaths.length > 0
      ? `too large to copy into this workspace: ${skippedIncludePaths.map(({ path }) => path).join(', ')}`
      : formatWorktreeIncludeCopyWarning(skippedIncludePaths)
  if (includeCopyWarning) {
    console.warn(`[worktree-include] ${includeCopyWarning}`)
  }
  return {
    worktree,
    metadataResult,
    ...(includeCopyWarning ? { includeCopyWarning } : {}),
    ...exhaustion
  }
}
