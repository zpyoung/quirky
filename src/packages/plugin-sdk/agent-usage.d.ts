import type { AgentUsageSample } from './worker.js'

/**
 * The ID that `agentUsage@1` uses for a session. Its samples and `session()` don't take the ID that
 * `sessions@1` returned.
 */
export function usageSessionId(projectKey: string, sessionId: string): string

/**
 * What each sample added to its session's cost, in micros of its own currency, or null when that is
 * unknown. A sample's `micros` is a running total that starts again when the agent restarts its
 * count, so neither the newest nor the highest total is what a session cost. Pass the samples in
 * the order the host returned them.
 */
export function addedCosts(
  samples: readonly Pick<AgentUsageSample, 'sessionId' | 'micros' | 'currency' | 'quality'>[]
): (bigint | null)[]
