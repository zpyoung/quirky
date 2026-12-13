import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { AgentWorkerLaunchOrigin } from '../../shared/agent-worker-launch-proof'

/** A bot's worker launch on a paired host: the secret its link keeps, and what the launch sends. */
export type BotWorkerLaunchBinding = { proof: string; origin: AgentWorkerLaunchOrigin }

const echoed = z.looseObject({ workerOrigin: z.looseObject({ proofHash: z.string() }) })

/** A fresh secret for one launch; the host only ever sees its hash until the claim. */
export function mintBotWorkerLaunchBinding(): BotWorkerLaunchBinding {
  const proof = randomBytes(32).toString('base64url')
  return {
    proof,
    origin: { proofHash: createHash('sha256').update(proof, 'utf8').digest('hex') }
  }
}

/**
 * The proof to keep for this launch's claim: only when the host echoed this very origin, which
 * says it recorded the binding. An older host drops the field, so its launch keeps none and its
 * worker is never claimed on the device's word alone.
 */
export function boundBotWorkerLaunchProof(
  binding: BotWorkerLaunchBinding | null,
  result: unknown
): string | null {
  if (binding === null) {
    return null
  }
  const parsed = echoed.safeParse(result)
  return parsed.success && parsed.data.workerOrigin.proofHash === binding.origin.proofHash
    ? binding.proof
    : null
}
