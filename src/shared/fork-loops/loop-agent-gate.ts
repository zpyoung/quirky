import { z } from 'zod'

const OpenFindingsSchema = z.number().int().min(1)

const LoopCriticVerdictSchema = z.discriminatedUnion('kind', [
  /** The work as it is now has no usable review yet. */
  z.object({ kind: z.literal('review') }).strict(),
  z.object({ kind: z.literal('clear') }).strict(),
  z.object({ kind: z.literal('objected'), open: OpenFindingsSchema }).strict(),
  z.object({ kind: z.literal('rounds-used'), open: OpenFindingsSchema }).strict(),
  z.object({ kind: z.literal('unavailable'), reason: z.string() }).strict()
])
export type LoopCriticVerdict = z.infer<typeof LoopCriticVerdictSchema>

/** What a loop's agent plan adds to a decision; absent without a plan. */
export const LoopAgentGateSchema = z
  .object({
    /** From `settledSince`, for the scope being decided; null when nothing restarted the count. */
    settledInWindow: z.number().int().nonnegative().nullable(),
    /** Null without a critic. Read only when everything else accepts the work. */
    critic: LoopCriticVerdictSchema.nullable()
  })
  .strict()
export type LoopAgentGate = z.infer<typeof LoopAgentGateSchema>
