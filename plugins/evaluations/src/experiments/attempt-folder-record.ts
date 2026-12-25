import { z } from 'zod'
import { tokenSchema } from '../evidence/evidence-records'

/** Kind of the state that keeps a person's folder. Its ID is the ID of the workspace. */
export const ATTEMPT_FOLDER = 'attempt-folder'

/** While the state is open, no cleanup may delete the folder: it can hold work. */
export const attemptFolderSchema = z.strictObject({
  /** State ID of the experiment, not the one that the dataset gave it. A search names its check. */
  experimentId: tokenSchema,
  operationId: tokenSchema,
  taskId: tokenSchema,
  arm: tokenSchema,
  repeat: z.number().int().positive(),
  /** `missing` has no result, which is never a failure. */
  phase: z.enum(['opening', 'open', 'taken', 'missing']),
  /** Of a `missing` one, in US dollars. Null or absent is unknown, never zero. */
  spentMicros: z.number().int().nonnegative().nullable().optional()
})

export type AttemptFolder = z.infer<typeof attemptFolderSchema>
