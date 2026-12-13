import { z } from 'zod'

const ProofHash = z.string().regex(/^[0-9a-f]{64}$/, 'Malformed worker launch proof hash')

/**
 * Binds a worker launch to the one caller-side record that may later claim it: the sha256 of a
 * secret that record alone holds. A host that knows this field echoes it on the launch result; a
 * host that doesn't drops it, so the caller learns from the echo whether this launch was bound.
 */
export const AgentWorkerLaunchOrigin = z.object({ proofHash: ProofHash }).strict()
export type AgentWorkerLaunchOrigin = z.infer<typeof AgentWorkerLaunchOrigin>

/** The secret whose hash a launch's origin committed to, presented once to claim the worker. */
export const AgentWorkerLaunchProof = z.string().min(32).max(128)
