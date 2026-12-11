import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { GitStatusResult } from '../../shared/git-status-types'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { Repo } from '../../shared/repo-types'
import type { Worktree } from '../../shared/worktree/types'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import type {
  ClosePreview,
  ClosePreviewMember,
  ClosePreviewReview,
  Member
} from '../../shared/fork-workstreams/workstream-types'
import { gitExecFileAsync, gitOptionalLocksDisabledEnv } from '../git/runner'
import { getStatus } from '../git/status'
import { getSafeRelativePath } from '../git/worktree-symlink-detection'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'

/** What a member's workspace looks like right now; `unknown` means the host could not say. */
export type MemberEvidence = {
  displayName?: string
  repoLabel?: string
  exists: boolean
  dirtyFileCount: number | 'unknown'
  unpushedCommitCount: number | 'unknown'
  review: ClosePreviewReview
  /** Host-only: the registration and Git state behind the projected counts. */
  reviewSnapshot?: string
  canRemoveReviewed?: boolean
}

export type MemberEvidenceReader = (member: Member, reviewed?: boolean) => Promise<MemberEvidence>

export const UNKNOWN_MEMBER_EVIDENCE: MemberEvidence = {
  exists: true,
  dirtyFileCount: 'unknown',
  unpushedCommitCount: 'unknown',
  review: 'unknown'
}

/** Pre-checks removal only when nothing could be lost: owned, clean, fully pushed and merged. */
/** The note a removal summary carries when the member held uncommitted changes. */
export function describeDiscardedChanges(evidence: MemberEvidence | null): string {
  return evidence && typeof evidence.dirtyFileCount === 'number' && evidence.dirtyFileCount > 0
    ? ` (${evidence.dirtyFileCount} modified files discarded)`
    : ''
}

export function shouldPreselectRemove(member: Member, evidence: MemberEvidence): boolean {
  return (
    member.ownership === 'owned' &&
    evidence.exists &&
    evidence.dirtyFileCount === 0 &&
    evidence.unpushedCommitCount === 0 &&
    evidence.review === 'merged'
  )
}

export async function buildClosePreview(
  members: readonly Member[],
  readEvidence: MemberEvidenceReader
): Promise<ClosePreview> {
  const rows = await Promise.all(members.map((member) => readCloseMember(member, readEvidence)))
  return { members: rows.map((row) => row.preview) }
}

export async function readCloseMember(
  member: Member,
  readEvidence: MemberEvidenceReader,
  reviewed = false
): Promise<{ preview: ClosePreviewMember; snapshot?: string; removable: boolean }> {
  const { reviewSnapshot, canRemoveReviewed, ...evidence } = await readEvidence(
    member,
    reviewed
  ).catch(() => UNKNOWN_MEMBER_EVIDENCE)
  const removable =
    member.hostId === LOCAL_EXECUTION_HOST_ID &&
    member.ownership === 'owned' &&
    evidence.exists &&
    reviewSnapshot !== undefined &&
    canRemoveReviewed === true
  return {
    preview: {
      member,
      ...evidence,
      preselectRemove: (!reviewed || removable) && shouldPreselectRemove(member, evidence)
    },
    snapshot: reviewSnapshot,
    removable
  }
}

type EvidenceWorktree = Pick<
  Worktree,
  'id' | 'hostId' | 'repoId' | 'path' | 'displayName' | 'branch' | 'instanceId' | 'isMainWorktree'
>

type EvidenceRuntime = Pick<QuirkyRuntimeService, 'getHostedReviewForBranch'> & {
  showManagedWorktree(selector: string): Promise<EvidenceWorktree>
  listFolderWorkspaces(): Pick<
    FolderWorkspace,
    | 'id'
    | 'connectionId'
    | 'executionHostId'
    | 'name'
    | 'folderPath'
    | 'createdAt'
    | 'projectGroupId'
  >[]
  listRepos(): Pick<Repo, 'id' | 'kind' | 'connectionId' | 'executionHostId' | 'displayName'>[]
}

const LOCAL_BRANCH_PREFIX = 'refs/heads/'

function localBranchName(branch: string): string {
  return branch.startsWith(LOCAL_BRANCH_PREFIX) ? branch.slice(LOCAL_BRANCH_PREFIX.length) : branch
}

async function countUnpushedCommits(worktreePath: string): Promise<number | 'unknown'> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-list', '--count', 'HEAD', '--not', '--remotes'],
      {
        cwd: worktreePath
      }
    )
    const count = Number.parseInt(stdout.trim(), 10)
    return Number.isFinite(count) ? count : 'unknown'
  } catch {
    return 'unknown'
  }
}

async function readReview(
  runtime: EvidenceRuntime,
  repoId: string,
  branch: string | null
): Promise<ClosePreviewReview> {
  if (!branch) {
    return 'none'
  }
  try {
    const review = await runtime.getHostedReviewForBranch({
      repoSelector: repoId,
      branch: localBranchName(branch),
      currentHeadOid: null
    })
    return review ? review.state : 'none'
  } catch {
    return 'unknown'
  }
}

async function directoryIdentity(path: string): Promise<string> {
  const info = await lstat(path, { bigint: true })
  if (!info.isDirectory()) {
    throw new Error('Not a workspace directory')
  }
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`
}

async function gitReviewSnapshot(
  worktree: EvidenceWorktree,
  status: GitStatusResult
): Promise<string | undefined> {
  if (!status.head || status.didHitLimit || status.readError) {
    return
  }
  const { path, instanceId, repoId, branch } = worktree
  const [directory, { stdout }] = await Promise.all([
    directoryIdentity(path),
    gitExecFileAsync(['status', '--porcelain=v2', '--untracked-files=all', '--branch', '-z'], {
      cwd: path,
      env: gitOptionalLocksDisabledEnv()
    })
  ])
  if (!stdout.startsWith(`# branch.oid ${status.head}\0`)) {
    return
  }
  const hash = createHash('sha256')
  hash.update(JSON.stringify([path, instanceId, repoId, branch, directory]))
  hash.update('\0').update(stdout).update('\0')
  // Porcelain binds the index and path names; stat also catches edits with unchanged status.
  for (const row of status.entries) {
    if (row.submodule) {
      return
    }
    const candidate = getSafeRelativePath(row.path)
    if (!candidate.safe) {
      return
    }
    try {
      const entry = await lstat(join(path, candidate.rel), { bigint: true })
      if (entry.isDirectory()) {
        return
      }
      hash.update(`${entry.dev}:${entry.ino}:${entry.size}:${entry.mtimeNs}:${entry.ctimeNs}\0`)
    } catch (error) {
      if (
        row.status !== 'deleted' ||
        !(error instanceof Error) ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      ) {
        return
      }
      hash.update('missing\0')
    }
  }
  return hash.digest('hex')
}

/**
 * Reads evidence from this machine's checkouts. A member on another host yields `unknown` rather
 * than this machine's view of a different checkout.
 */
export function createLocalMemberEvidenceReader(runtime: EvidenceRuntime): MemberEvidenceReader {
  return async (member, reviewed): Promise<MemberEvidence> => {
    const scope = parseWorkspaceKey(member.workspaceKey)
    if (!scope || member.hostId !== LOCAL_EXECUTION_HOST_ID) {
      return UNKNOWN_MEMBER_EVIDENCE
    }
    if (scope.type === 'folder') {
      const folder = runtime
        .listFolderWorkspaces()
        .find((entry) => entry.id === scope.folderWorkspaceId && isRepoOnCatalogHost(entry))
      return {
        ...(folder ? { displayName: folder.name } : {}),
        ...(reviewed && folder
          ? {
              reviewSnapshot: JSON.stringify([
                folder.folderPath,
                folder.createdAt,
                folder.projectGroupId,
                await directoryIdentity(folder.folderPath).catch(() => null)
              ])
            }
          : {}),
        exists: folder !== undefined,
        dirtyFileCount: 0,
        unpushedCommitCount: 0,
        review: 'none'
      }
    }
    let worktree: EvidenceWorktree
    try {
      worktree = await runtime.showManagedWorktree(`id:${scope.worktreeId}`)
    } catch (error) {
      if (error instanceof Error && error.message === 'selector_not_found') {
        return { exists: false, dirtyFileCount: 0, unpushedCommitCount: 0, review: 'none' }
      }
      return UNKNOWN_MEMBER_EVIDENCE
    }
    if (worktree.id !== scope.worktreeId || worktree.hostId !== LOCAL_EXECUTION_HOST_ID) {
      return UNKNOWN_MEMBER_EVIDENCE
    }
    const repo = runtime
      .listRepos()
      .find(
        (entry) =>
          entry.id === worktree.repoId && entry.kind !== 'folder' && isRepoOnCatalogHost(entry)
      )
    const labels = {
      ...(worktree.displayName ? { displayName: worktree.displayName } : {}),
      ...(repo?.displayName ? { repoLabel: repo.displayName } : {})
    }
    const [status, review] = await Promise.all([
      getStatus(worktree.path, { includeLineStats: false }).catch(() => null),
      repo ? readReview(runtime, repo.id, worktree.branch || null) : ('unknown' as const)
    ])
    if (!status?.upstreamStatus) {
      return { ...UNKNOWN_MEMBER_EVIDENCE, ...labels, review }
    }
    const { hasUpstream, ahead } = status.upstreamStatus
    const unpushedCommitCount = hasUpstream ? ahead : await countUnpushedCommits(worktree.path)
    return {
      ...labels,
      ...(reviewed
        ? {
            reviewSnapshot: await gitReviewSnapshot(worktree, status).catch(() => undefined),
            canRemoveReviewed:
              worktree.isMainWorktree === false &&
              repo !== undefined &&
              unpushedCommitCount !== 'unknown'
          }
        : {}),
      exists: true,
      dirtyFileCount: status.entries.length,
      unpushedCommitCount,
      review
    }
  }
}
