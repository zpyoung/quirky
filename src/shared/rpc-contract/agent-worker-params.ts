import { z } from 'zod'

const Id = z.string().trim().min(1).max(256)
const Owner = { assignmentId: Id, attempt: z.number().int().min(1) }

/** Claims a worker this caller launched for one assignment attempt, by what its launch returned. */
export const AgentWorkerClaimParams = z
  .object({
    ...Owner,
    worker: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('structured'), sessionId: Id }).strict(),
      z.object({ kind: z.literal('terminal'), launchHandle: Id }).strict()
    ])
  })
  .strict()

/** Reads or stops the one worker an earlier claim proved, for the same caller and attempt. */
export const AgentWorkerControlParams = z
  .object({ ...Owner, claim: z.string().min(16).max(128) })
  .strict()
