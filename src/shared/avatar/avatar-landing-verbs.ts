import { z } from 'zod'
import { NonEmpty, WorktreeArgs } from './avatar-verb-arg-schemas'
import { rpcVerb, targetOf } from './avatar-verb-definition'

export const AVATAR_LANDING_VERBS = [
  rpcVerb({
    name: 'worktree.rm',
    keywords: ['remove worktree', 'delete worktree', 'rm', 'clean up worktree'],
    method: 'worktree.rm',
    summary: 'Remove a worktree from Quirky and git',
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
