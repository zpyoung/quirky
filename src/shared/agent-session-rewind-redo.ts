import { z } from 'zod'

export const AgentSessionRewindRedoTargetSchema = z.object({
  itemId: z.string().min(1).max(4096),
  restoreFiles: z.boolean()
})
export type AgentSessionRewindRedoTarget = z.infer<typeof AgentSessionRewindRedoTargetSchema>

export const AgentSessionRewindRedoBoundarySchema = z
  .object({
    operationId: z.string().min(1).max(4096),
    sequence: z.number().int().positive(),
    fileRestoreDirectory: z.string().min(1).max(4096).optional()
  })
  .strict()
export type AgentSessionRewindRedoBoundary = z.infer<typeof AgentSessionRewindRedoBoundarySchema>

export const AgentSessionRewindRedoOfferSchema = AgentSessionRewindRedoTargetSchema.extend({
  expectedEpoch: z.string().min(1).max(4096),
  fence: z.number().int().nonnegative(),
  redoOf: AgentSessionRewindRedoBoundarySchema
})
export type AgentSessionRewindRedoOffer = z.infer<typeof AgentSessionRewindRedoOfferSchema>
