import { z } from 'zod'

const LoopCheckpointTargetSchema = z
  .object({ loopId: z.string().min(1), checkpoint: z.number().int().min(1) })
  .strict()

export const LoopPreviewRestoreParamsSchema = LoopCheckpointTargetSchema
export const LoopExportCheckpointParamsSchema = LoopCheckpointTargetSchema

/** Null clears an earlier choice. */
export const LoopChooseCheckpointParamsSchema = LoopCheckpointTargetSchema.extend({
  checkpoint: LoopCheckpointTargetSchema.shape.checkpoint.nullable()
}).strict()

export const LoopApplyRestoreParamsSchema = LoopCheckpointTargetSchema.extend({
  token: z.string().min(1),
  paths: z.array(z.string().min(1)).min(1).max(5000),
  includeNotOwned: z.boolean().optional()
}).strict()

export const LoopRecordEffectParamsSchema = z
  .object({ loopId: z.string().min(1), description: z.string().trim().min(1).max(2000) })
  .strict()
