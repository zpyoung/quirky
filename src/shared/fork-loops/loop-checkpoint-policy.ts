import { z } from 'zod'

export const LOOP_CHECKPOINT_VERSION = 1

export function staysInWorkspace(path: string): boolean {
  return path
    .split('/')
    .every((part) => !['', '.', '..'].includes(part) && part.toLowerCase() !== '.git')
}

/**
 * Opts an adaptive loop into checkpoints. `explorationIterations` is how many iterations in a row
 * may end worse than the best verified result before the loop asks, or recovers on its own.
 */
export const LoopCheckpointPolicySchema = z
  .object({
    version: z.literal(LOOP_CHECKPOINT_VERSION),
    explorationIterations: z.number().int().min(0).max(100),
    recovery: z.enum(['ask', 'automatic']),
    /** Files and folders git does not hold: ignored results, or anything in a plain folder. */
    outputs: z
      .array(
        z
          .string()
          .min(1)
          .max(1000)
          .refine(staysInWorkspace, { message: 'Name an output by its path inside the workspace' })
      )
      .max(50)
      .optional()
  })
  .strict()
export type LoopCheckpointPolicy = z.infer<typeof LoopCheckpointPolicySchema>

export const CHECKPOINTS_NEED_OBJECTIVE =
  'Checkpoints compare verified results, so the loop needs an objective first'
