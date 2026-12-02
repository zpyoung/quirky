import { z } from 'zod'
import { WORKTREE_TAG_COLORS } from '../worktree-tags/worktree-tag-types'

const WorktreeTagColorParam = z.enum(WORKTREE_TAG_COLORS).nullable().optional()

export const WorktreeTagCreate = z.object({
  name: z.string(),
  color: WorktreeTagColorParam
})

export const WorktreeTagUpdate = z.object({
  name: z.string(),
  newName: z.string().optional(),
  color: WorktreeTagColorParam
})

export const WorktreeTagDelete = z.object({
  name: z.string()
})
