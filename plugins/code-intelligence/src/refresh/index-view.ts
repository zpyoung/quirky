import { z } from 'zod'
import { isSourcePath } from './workspace-source'

export const relativePath = z.string().min(1).max(512).refine(isSourcePath)

/** How a caller names one workspace seen one way. */
export const indexView = {
  workspaceId: z
    .string()
    .regex(/^(worktree|folder):[^\0\r\n]+$/)
    .max(4110),
  tree: z.enum(['working', 'head', 'base']).default('working'),
  /** Needed for `base`, which reads where HEAD left this commit. */
  base: z
    .string()
    .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
    .optional(),
  within: relativePath.optional(),
  overlays: z
    .array(
      z.strictObject({
        relativePath,
        version: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/),
        content: z.string().max(1024 * 1024)
      })
    )
    .max(16)
    .default([])
}
