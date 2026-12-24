import { z } from 'zod'
import { workCreateParamsSchema } from './work-start-v1'

/** Carries the complete owner-reviewed instructions without changing the v1 title-only contract. */
export const workCreateWithPromptSchema = workCreateParamsSchema.extend({
  workspace: workCreateParamsSchema.shape.workspace.regex(/^(folder|worktree):.+$/),
  prompt: z.string().min(1).max(32_768)
})
