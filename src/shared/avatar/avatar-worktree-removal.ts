import { z } from 'zod'
import { NonEmpty } from './avatar-verb-arg-schemas'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host'

/** Exact worktrees covered by one approval, never a filter that can grow while waiting. */
export const AvatarWorktreeRemoveBatchArgs = z
  .object({
    worktrees: z.array(NonEmpty).min(1).max(100)
  })
  .strict()

/** Host evidence required for a reviewed removal; older hosts fail closed. */
export const AvatarWorktreeRemovalCandidate = z.looseObject({
  worktreeId: NonEmpty,
  repoId: NonEmpty,
  repoName: NonEmpty,
  displayName: z.string(),
  branch: z.string(),
  path: NonEmpty,
  removalSafetyChecked: z.literal(true),
  executionHostId: z.literal(LOCAL_EXECUTION_HOST_ID),
  fingerprint: NonEmpty,
  blockers: z.array(z.string()),
  git: z.looseObject({
    clean: z.boolean().nullable(),
    checkedAt: z.number().nullable(),
    merge: z
      .looseObject({
        headInDefaultBranch: z.boolean(),
        mergedReview: z.looseObject({ containsHead: z.boolean() }).optional()
      })
      .optional(),
    atRiskLocalFiles: z.looseObject({ count: z.number(), complete: z.boolean() }).nullish()
  })
})

export type AvatarWorktreeRemovalCandidate = z.infer<typeof AvatarWorktreeRemovalCandidate>

/** Why this checkout cannot join a merged, lossless removal batch. */
export function avatarWorktreeRemovalBlocker(
  candidate: AvatarWorktreeRemovalCandidate
): string | null {
  if (candidate.blockers.length > 0) {
    return candidate.blockers.join(', ')
  }
  const { git } = candidate
  if (git.clean !== true || git.checkedAt === null) {
    return 'Git could not confirm a clean checkout'
  }
  if (git.merge?.headInDefaultBranch !== true && git.merge?.mergedReview?.containsHead !== true) {
    return 'the current commits are not confirmed merged'
  }
  if (git.atRiskLocalFiles?.complete !== true || git.atRiskLocalFiles.count !== 0) {
    return 'local ignored files may be lost'
  }
  return null
}

/** Binds consent to the checkout, its current commits, and its host-provided name. */
export function avatarWorktreeRemovalFingerprint(
  candidate: AvatarWorktreeRemovalCandidate
): string {
  return JSON.stringify([
    candidate.worktreeId,
    candidate.repoId,
    candidate.repoName,
    candidate.displayName,
    candidate.branch,
    candidate.path,
    candidate.fingerprint
  ])
}
