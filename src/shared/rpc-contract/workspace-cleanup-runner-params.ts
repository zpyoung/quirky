import * as z from 'zod'
import { WorkspaceCleanupRulesParam } from './workspace-cleanup-policy-params'
import { WorktreeRemove } from './worktree-params'

/** Previews the host's rules, or `rules` in place of its global rules; project overrides still apply. */
export const WorkspaceCleanupPreviewParams = z
  .object({ rules: WorkspaceCleanupRulesParam.optional() })
  .strict()
  .default({})

/** Starts a run now, or joins the one already going. */
export const WorkspaceCleanupRunNowParams = z
  .object({ trigger: z.enum(['run-now', 'cli']).optional() })
  .strict()
  .default({})

export const WorkspaceCleanupRemoveReviewedParams = WorktreeRemove.pick({
  worktree: true,
  hostId: true,
  force: true,
  runHooks: true,
  approvedArchiveHash: true
}).extend({ receipt: z.string().regex(/^[a-f0-9]{64}$/) })

/** The workspaces this client holds unsaved editor buffers in on this host; replaces its last report. */
export const WorkspaceCleanupReportUnsavedEditorsParams = z
  .object({
    worktreeIds: z.array(z.string().min(1).max(4096)).max(5000),
    /** One per client window: windows sharing a socket each keep their own report. */
    reporterId: z.string().min(1).max(128).optional()
  })
  .strict()
