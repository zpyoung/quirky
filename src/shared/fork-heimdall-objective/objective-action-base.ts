import { z } from 'zod'

export const IdSchema = z.string().trim().min(1).max(1_024)
export const ActionBase = {
  capability: IdSchema,
  visibility: z.literal('local'),
  contentIdentity: IdSchema,
  evidenceKey: IdSchema
} as const
export const ReplaySafeSchema = z.literal('replay-safe')
