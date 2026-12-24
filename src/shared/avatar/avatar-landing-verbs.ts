import { z } from 'zod'
import { NonEmpty, WorktreeArgs } from './avatar-verb-arg-schemas'
import { inHostVerb, rpcVerb, targetOf } from './avatar-verb-definition'
import { AvatarWorktreeRemoveBatchArgs } from './avatar-worktree-removal'

export const AVATAR_LANDING_VERBS = [
  inHostVerb({
    name: 'worktree.rmBatch',
    tier: 'core',
    keywords: ['remove worktrees', 'delete worktrees', 'bulk cleanup', 'merged worktrees'],
    summary:
      'Remove named merged worktrees with nothing at risk, with one approval listing removals and what stays with reasons. Includes worktrees outside the sidebar. Rebuildable files need no pre-deletion. Never delegate deletion or delete files to pass a failed check. Rechecks each at removal; changed or unsafe worktrees stay. Never a standing permission.',
    effect: 'mutate',
    args: AvatarWorktreeRemoveBatchArgs
  }),
  rpcVerb({
    name: 'worktree.rm',
    keywords: ['remove worktree', 'delete worktree', 'rm', 'clean up worktree'],
    method: 'worktree.rm',
    summary:
      'Remove one worktree from Quirky and git; use worktree.rmBatch for merged, lossless cleanup of several',
    effect: 'mutate',
    args: WorktreeArgs,
    toParams: (args) => ({ worktree: args.worktree }),
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId),
    irreversible: (_params, state) => state.unmergedCommitCount !== 0
  }),
  rpcVerb({
    name: 'hostedReview.merge',
    keywords: ['merge', 'merge pr', 'merge review', 'squash', 'rebase', 'land'],
    method: 'hostedReview.merge',
    summary: "Merge a worktree's review once the provider's merge gates pass",
    effect: 'mutate',
    args: z
      .object({ worktree: NonEmpty, method: z.enum(['merge', 'squash', 'rebase']).optional() })
      .strict(),
    toParams: (args) => ({
      worktree: args.worktree,
      ...(args.method === undefined ? {} : { method: args.method }),
      confirm: true
    }),
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId)
  })
] as const
