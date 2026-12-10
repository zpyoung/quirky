import { z } from 'zod'

export const HOME_STATS_KEY = 'home-stats-v1'
export const HOME_WORKTREE_INFO_KEY = 'home-worktree-info-v1'

export const homeWorktreeInfoSchema = z.object({
  hostId: z.string(),
  totalWorktrees: z.number().int().nonnegative(),
  activeCount: z.number().int().nonnegative(),
  unreadCount: z.number().int().nonnegative().optional().catch(undefined),
  lastActiveWorktree: z
    .looseObject({
      worktreeId: z.string(),
      displayName: z.string(),
      repo: z.string(),
      branch: z.string(),
      liveTerminalCount: z.number(),
      status: z
        .enum(['working', 'active', 'permission', 'done', 'inactive'])
        .optional()
        .catch(undefined),
      lastOutputAt: z.number().optional().catch(undefined)
    })
    .nullable()
    .catch(null),
  countsProvenAt: z.number().optional().catch(undefined),
  catalogUnavailable: z.boolean().optional().catch(undefined),
  staleCounts: z.boolean().optional().catch(undefined)
})
