import { z } from 'zod'
import { AgentWorkerLaunchProof } from '../agent-worker-launch-proof'

const Id = z.string().trim().min(1).max(256)
const Owner = { assignmentId: Id, attempt: z.number().int().min(1) }

/**
 * Claims a worker this caller launched for one assignment attempt, by what its launch returned
 * and the proof its launch's `workerOrigin` committed to.
 */
export const AgentWorkerClaimParams = z
  .object({
    ...Owner,
    launchProof: AgentWorkerLaunchProof.optional(),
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
