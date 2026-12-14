import { z } from 'zod'

const id = z.string().min(1).max(256)
export const botHandoffLineage = z.strictObject({
  runId: id,
  stepId: id,
  depth: z.number().int().nonnegative()
})
export type BotHandoffLineage = z.infer<typeof botHandoffLineage>
