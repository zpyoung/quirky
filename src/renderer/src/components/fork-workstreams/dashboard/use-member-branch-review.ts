import { useEffect, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { isMacAppDataPath } from '@/lib/passive-macos-app-data-access'
import { isWindowVisible } from '@/lib/window-visibility-interval'
import { resolveWorkspaceReview } from '@/components/sidebar/fork-workspace-review-filters/workspace-review-resolution'
import { isWebClient } from '@/components/sidebar/worktree-card-model'
import type { WorktreeCardPrDisplay } from '@/components/sidebar/worktree-card-pr-display'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review-cache-identity'
import { findIndexedWorktreeOwnerForHost } from '@/lib/worktree-runtime-owner-index'
import { findRepoForHost } from '@/store/slices/repo-host-identity'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  normalizeHostPart,
  parseExecutionHostId
} from '../../../../../shared/execution-host'
import { isFolderRepo } from '../../../../../shared/repo-kind'
import type { Repo } from '../../../../../shared/repo-types'
import {
  getWorkspaceAttachmentKey,
  getWorkspaceAttachmentUrlScope
} from '../../../../../shared/workspace-attachment-normalization'
import { getWorkspaceAttachments } from '../../../../../shared/workspace-attachments'
import {
  summarizeWorkspaceReviewChecks,
  type WorkspaceReviewCheckDetails,
  type WorkspaceReviewChecksSummary
} from '../../../../../shared/workspace-review-checks'
import { getWorktreeGitIdentityDisplay } from '../../../../../shared/worktree/git-identity-display'
import type { Worktree, WorkspaceAttachment } from '../../../../../shared/worktree/types'

export type MemberBranchTarget = { worktree: Worktree | null; repo: Repo | undefined }

function getSshTargetId(hostId: string | undefined): string | null {
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'ssh' ? parsed.targetId : null
}

function resolveNestedSshCheckout(args: {
  worktreeId: string
  sshTargetId: string
  runtimeHostId: string
  runtimeEnvironmentId: string
  worktreesByRepo: Record<string, readonly Worktree[]>
  repos: readonly Repo[]
}): MemberBranchTarget {
  const { worktreeId, sshTargetId, runtimeHostId, runtimeEnvironmentId, worktreesByRepo, repos } =
    args
  for (const worktrees of Object.values(worktreesByRepo)) {
    for (const worktree of worktrees) {
      if (
        worktree.id !== worktreeId ||
        worktree.runtimeOwnerEnvironmentId !== runtimeEnvironmentId ||
        getSshTargetId(worktree.hostId) !== sshTargetId
      ) {
        continue
      }
      const repo = repos.find(
        (candidate) =>
          candidate.id === worktree.repoId &&
          getRepoExecutionHostId(candidate) === runtimeHostId &&
          normalizeHostPart(candidate.connectionId) === sshTargetId
      )
      return { worktree, repo }
    }
  }
  return { worktree: null, repo: undefined }
}

/**
 * The worktree and repo a member claim points at, resolved on the host that owns the checkout so
 * two hosts exposing the same worktree id never answer for each other. A paired host serializes
 * its own claims as local, so those take the owning host the client selects; its nested SSH
 * claims resolve only inside that owner, never to a client-local SSH twin.
 */
export function resolveMemberCheckout(args: {
  worktreeId: string
  memberHostId: string
  ownerHostId: string | null
  worktreesByRepo: Record<string, readonly Worktree[]>
  repos: readonly Repo[]
}): MemberBranchTarget {
  const { worktreeId, memberHostId, ownerHostId, worktreesByRepo, repos } = args
  const ownerHost = parseExecutionHostId(ownerHostId)
  const memberHost = parseExecutionHostId(memberHostId)
  if (ownerHost?.kind === 'runtime' && memberHost?.kind === 'ssh') {
    return resolveNestedSshCheckout({
      worktreeId,
      sshTargetId: memberHost.targetId,
      runtimeHostId: ownerHost.id,
      runtimeEnvironmentId: ownerHost.environmentId,
      worktreesByRepo,
      repos
    })
  }
  const hostId = normalizeExecutionHostId(
    ownerHostId && memberHostId === LOCAL_EXECUTION_HOST_ID ? ownerHostId : memberHostId
  )
  const owner = hostId ? findIndexedWorktreeOwnerForHost(worktreesByRepo, worktreeId, hostId) : null
  const worktree = owner ? worktreesByRepo[owner.repoId]?.find((item) => item === owner) : undefined
  if (!worktree || !hostId) {
    return { worktree: null, repo: undefined }
  }
  return {
    worktree,
    repo: findRepoForHost(repos, worktree.repoId, { hostId }) ?? undefined
  }
}

type BranchLookup = {
  worktree: Worktree
  repo: Repo
  branch: string
  cacheKey: string
}

function branchLookupFor({ worktree, repo }: MemberBranchTarget): BranchLookup | null {
  if (!worktree || !repo || isFolderRepo(repo) || worktree.isBare) {
    return null
  }
  const identity = getWorktreeGitIdentityDisplay(worktree)
  if (identity?.kind !== 'branch') {
    return null
  }
  const cacheKey = getHostedReviewCacheKey(
    repo.path,
    identity.branchName,
    null,
    repo.id,
    repo.connectionId,
    repo.executionHostId,
    true
  )
  return { worktree, repo, branch: identity.branchName, cacheKey }
}

/**
 * The review the forge has for each member's branch, found the way a worktree card finds it, so a
 * draft PR shows without being attached by hand. Entries line up with `targets`; null means none.
 */
export function useMemberBranchReviews(
  targets: readonly MemberBranchTarget[]
): (WorktreeCardPrDisplay | null)[] {
  const fetchHostedReviewForBranch = useAppStore((s) => s.fetchHostedReviewForBranch)
  const lookups = useMemo(() => targets.map(branchLookupFor), [targets])
  const entries = useAppStore(
    useShallow((s) =>
      lookups.map((lookup) => (lookup ? s.hostedReviewCache?.[lookup.cacheKey] : undefined))
    )
  )

  useEffect(() => {
    if (isWebClient() || !isWindowVisible()) {
      return
    }
    for (const lookup of lookups) {
      if (!lookup || isMacAppDataPath(lookup.repo.path)) {
        continue
      }
      void fetchHostedReviewForBranch(lookup.repo.path, lookup.branch, {
        repoId: lookup.repo.id,
        repoOwnerExecutionHostId: getRepoExecutionHostId(lookup.repo),
        linkedGitHubPR: lookup.worktree.linkedPR ?? null,
        linkedGitLabMR: lookup.worktree.linkedGitLabMR ?? null,
        currentHeadOid: lookup.worktree.head ?? null,
        staleWhileRevalidate: true
      }).catch(() => {})
    }
  }, [fetchHostedReviewForBranch, lookups])

  return useMemo(
    () =>
      lookups.map((lookup, index) =>
        lookup ? resolveWorkspaceReview(lookup.worktree, entries[index], undefined).prDisplay : null
      ),
    [lookups, entries]
  )
}

function branchReviewAttachment(review: WorktreeCardPrDisplay): WorkspaceAttachment | null {
  if (review.provider !== 'github' && review.provider !== 'gitlab') {
    return null
  }
  return {
    provider: review.provider,
    type: review.provider === 'gitlab' ? 'mr' : 'pr',
    number: review.number,
    title: review.title,
    ...(review.url ? { url: review.url } : {})
  }
}

function alreadyAttached(
  attachments: readonly WorkspaceAttachment[],
  review: WorkspaceAttachment
): boolean {
  return attachments.some(
    (item) =>
      item.type !== 'issue' &&
      item.provider === review.provider &&
      item.number === review.number &&
      (!item.url ||
        !review.url ||
        getWorkspaceAttachmentUrlScope(item) === getWorkspaceAttachmentUrlScope(review))
  )
}

/**
 * Checks across the reviews attached to a worktree plus the one discovered for its branch. A
 * discovered review that is also attached counts once.
 */
export function summarizeDeliveryReviews(
  worktree: Worktree,
  branchReview: WorktreeCardPrDisplay | null,
  details: Readonly<Record<string, WorkspaceReviewCheckDetails | undefined>>
): WorkspaceReviewChecksSummary {
  const attachments = getWorkspaceAttachments(worktree)
  const discovered = branchReview ? branchReviewAttachment(branchReview) : null
  if (!branchReview || !discovered || alreadyAttached(attachments, discovered)) {
    return summarizeWorkspaceReviewChecks(attachments, details)
  }
  return summarizeWorkspaceReviewChecks([...attachments, discovered], {
    ...details,
    [getWorkspaceAttachmentKey(discovered)]: {
      review: {
        provider: discovered.provider,
        number: discovered.number,
        url: discovered.url,
        status: branchReview.status
      }
    }
  })
}
