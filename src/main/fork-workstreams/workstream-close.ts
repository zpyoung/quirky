import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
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
import { gitExecFileAsync } from '../git/runner'
import { getStatus } from '../git/status'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'

/** What a member's workspace looks like right now; `unknown` means the host could not say. */
export type MemberEvidence = {
  displayName?: string
  repoLabel?: string
  exists: boolean
  dirtyFileCount: number | 'unknown'
  unpushedCommitCount: number | 'unknown'
  review: ClosePreviewReview
}

export type MemberEvidenceReader = (member: Member) => Promise<MemberEvidence>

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
  const rows = await Promise.all(
    members.map(async (member): Promise<ClosePreviewMember> => {
      const evidence = await readEvidence(member).catch(() => UNKNOWN_MEMBER_EVIDENCE)
      return { member, ...evidence, preselectRemove: shouldPreselectRemove(member, evidence) }
    })
  )
  return { members: rows }
}

type EvidenceRuntime = Pick<QuirkyRuntimeService, 'getHostedReviewForBranch'> & {
  showManagedWorktree(
    selector: string
  ): Promise<Pick<Worktree, 'id' | 'hostId' | 'repoId' | 'path' | 'displayName' | 'branch'>>
  listFolderWorkspaces(): Pick<
    FolderWorkspace,
    'id' | 'connectionId' | 'executionHostId' | 'name'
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

/**
 * Reads evidence from this machine's checkouts. A member on another host yields `unknown` rather
 * than this machine's view of a different checkout.
 */
export function createLocalMemberEvidenceReader(runtime: EvidenceRuntime): MemberEvidenceReader {
  return async (member) => {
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
        exists: folder !== undefined,
        dirtyFileCount: 0,
        unpushedCommitCount: 0,
        review: 'none'
      }
    }
    let worktree: Awaited<ReturnType<EvidenceRuntime['showManagedWorktree']>>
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
      repo ? readReview(runtime, repo.id, worktree.branch || null) : 'unknown'
    ])
    if (!status?.upstreamStatus) {
      return { ...UNKNOWN_MEMBER_EVIDENCE, ...labels, review }
    }
    const { hasUpstream, ahead } = status.upstreamStatus
    return {
      ...labels,
      exists: true,
      dirtyFileCount: status.entries.length,
      unpushedCommitCount: hasUpstream ? ahead : await countUnpushedCommits(worktree.path),
      review
    }
  }
}
