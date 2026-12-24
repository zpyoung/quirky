import { z } from 'zod'
import { NonEmpty } from './avatar-verb-arg-schemas'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host'
import type { WorkspaceCleanupBlocker } from '../workspace-cleanup'

/** Names the review notes that removing either kind of workspace would discard. */
export function avatarWorktreeReviewNotesDisplay(count: number | null): string {
  return count === null
    ? 'Could not count the review notes that removal would discard.'
    : `${count} review ${count === 1 ? 'note' : 'notes'} will be discarded with this workspace.`
}

export const AvatarWorktreeLocalFiles = z.looseObject({
  count: z.number().int().nonnegative(),
  complete: z.boolean(),
  samplePaths: z.array(z.string()).optional(),
  paths: z.array(z.string()).optional()
})

const BLOCKER_LABELS: Record<WorkspaceCleanupBlocker, string> = {
  'main-worktree': 'This is the main checkout',
  'folder-repo': 'This is a folder workspace, not a removable checkout',
  pinned: 'You pinned this worktree',
  'active-workspace': 'You have this worktree open',
  'running-terminal': 'A terminal is still doing work',
  'terminal-liveness-unknown': 'Could not check whether its terminals are still doing work',
  'dirty-editor-buffer': 'An editor has unsaved changes',
  'volatile-local-context': 'It holds unsaved local work',
  'recent-visible-context': 'It has recently used tabs or notes',
  'live-agent': 'An agent has not finished',
  'open-pr': 'Its pull request is still open',
  'pr-state-unknown': 'Could not check whether its pull request is still open',
  'workstream-member': 'An open workstream still uses it',
  'avatar-held': 'The avatar still has an unresolved item about it',
  'ssh-disconnected': 'Its host is disconnected',
  'git-status-error': 'Could not read its Git status',
  'dirty-files': 'It has uncommitted changes or untracked files',
  'ignored-files': 'It may hold local files that Git does not save',
  'unpushed-commits': 'It has commits that have not been pushed',
  'unknown-base': 'Could not confirm its commits are saved elsewhere',
  dismissed: 'You excluded it from cleanup'
}

/** Names files removal would lose, and says explicitly when more could not be checked. */
export function avatarWorktreeLocalFilesDisplay(
  files: z.infer<typeof AvatarWorktreeLocalFiles> | null | undefined
): string[] {
  if (files == null) {
    return [
      'Could not read the local files Git ignores. Those files may be lost if this worktree is removed.'
    ]
  }
  const paths = files.paths ?? files.samplePaths ?? []
  const lines =
    files.count > 0
      ? ['Local files Git does not save would be lost:', ...paths.map((path) => `  ${path}`)]
      : []
  if (files.count > paths.length) {
    lines.push(`${files.count - paths.length} more local files or folders are not listed.`)
  }
  if (!files.complete) {
    lines.push('Could not finish checking local files Git ignores; more files may be lost.')
  }
  return lines.length > 0 ? lines : ['No unique local files Git ignores were found.']
}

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
  localContext: z.looseObject({ diffCommentCount: z.number().int().nonnegative() }).optional(),
  git: z.looseObject({
    clean: z.boolean().nullable(),
    checkedAt: z.number().nullable(),
    merge: z
      .looseObject({
        headInDefaultBranch: z.boolean(),
        mergedReview: z.looseObject({ containsHead: z.boolean() }).optional()
      })
      .optional(),
    atRiskLocalFiles: AvatarWorktreeLocalFiles.nullish()
  })
})

export type AvatarWorktreeRemovalCandidate = z.infer<typeof AvatarWorktreeRemovalCandidate>

/** Why this checkout cannot join a merged, lossless removal batch. */
export function avatarWorktreeRemovalBlocker(
  candidate: AvatarWorktreeRemovalCandidate
): string | null {
  const count = candidate.localContext?.diffCommentCount
  if (count === undefined) {
    return 'Could not check whether this worktree holds your review notes'
  }
  if (count > 0) {
    return `It holds ${count} review ${count === 1 ? 'note' : 'notes'} you left on this worktree`
  }
  if (candidate.blockers.length > 0) {
    const reasons = candidate.blockers.map(
      (blocker) =>
        Object.entries(BLOCKER_LABELS).find(([key]) => key === blocker)?.[1] ??
        `The host reported a removal check this version does not understand: ${blocker}`
    )
    const summary = reasons.join('. ')
    if (candidate.blockers.includes('ignored-files')) {
      return [summary, ...avatarWorktreeLocalFilesDisplay(candidate.git.atRiskLocalFiles)].join(
        '\n'
      )
    }
    return summary
  }
  const { git } = candidate
  if (git.clean !== true || git.checkedAt === null) {
    return 'Git could not confirm a clean checkout'
  }
  if (git.merge?.headInDefaultBranch !== true && git.merge?.mergedReview?.containsHead !== true) {
    return 'the current commits are not confirmed merged'
  }
  if (git.atRiskLocalFiles?.complete !== true || git.atRiskLocalFiles.count !== 0) {
    return avatarWorktreeLocalFilesDisplay(git.atRiskLocalFiles).join('\n')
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
