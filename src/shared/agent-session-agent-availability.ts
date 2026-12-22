/**
 * `agentSession.subscribeAvailability`: the health of this host's installed agents, from each
 * agent's location rule and installed-release check on the host itself, not in any workspace.
 * Every frame is the complete snapshot and replaces the one before. Published only by hosts
 * advertising the availability capability; `agentSession.agents` stays the static list.
 */

import { z } from 'zod'
import { isStructuredAgentId } from './agent-session-provider-handle-encoding'
import { pluginAgentInstallSchema } from './plugins/plugin-agent-manifest'
import { openEnum } from './zod-salvage'

export const AGENT_SESSION_AVAILABILITY_METHOD = 'agentSession.subscribeAvailability'

const detailSchema = z.object({
  kind: z.enum(['program-missing', 'version-unsupported', 'approval-needed', 'plugin-off']),
  found: z.string().max(64).optional().catch(undefined),
  supported: z.string().max(256).optional().catch(undefined),
  install: pluginAgentInstallSchema.optional().catch(undefined)
})

/** Why a plugin's agent can't start, beyond what `reason` tells an older client. */
export type AgentSessionAvailabilityDetail = z.infer<typeof detailSchema>

/** `refused` carries the reason (`agent`: this host cannot run its chat); `unknown` is a check that
 *  could not answer, which is never a refusal. */
export type AgentSessionAgentAvailability = {
  agent: string
  detail?: AgentSessionAvailabilityDetail
} & ({ state: 'available' } | { state: 'refused'; reason?: string } | { state: 'unknown' })

export type AgentSessionAvailabilityFrame = {
  type: 'availability'
  agents: AgentSessionAgentAvailability[]
  /** Rises when an agent is added, removed or renamed, or changes its icon; a client then reads
   *  `agentSession.agents` again. Absent from older hosts. */
  rosterRevision?: number
}

const MAX_AGENTS = 128

const rowSchema = z.object({
  agent: z.string().refine(isStructuredAgentId),
  // A state this build does not know claims nothing.
  state: openEnum(['available', 'refused', 'unknown'] as const, 'unknown'),
  reason: z.string().max(64).optional(),
  detail: detailSchema.optional().catch(undefined)
})

const rosterRevisionSchema = z.object({
  type: z.literal('availability'),
  rosterRevision: z.number().int().nonnegative()
})

/** The frame's roster revision, or undefined when it carries none this build can read. */
export function readAgentSessionRosterRevision(value: unknown): number | undefined {
  return rosterRevisionSchema.safeParse(value).data?.rosterRevision
}

/** One frame's answers by agent, or null when the frame is not an availability frame. */
export function decodeAgentSessionAvailabilityFrame(
  value: unknown
): ReadonlyMap<string, AgentSessionAgentAvailability> | null {
  if (typeof value !== 'object' || value === null || !('type' in value) || !('agents' in value)) {
    return null
  }
  if (value.type !== 'availability' || !Array.isArray(value.agents)) {
    return null
  }
  const byAgent = new Map<string, AgentSessionAgentAvailability>()
  for (const row of value.agents.slice(0, MAX_AGENTS)) {
    const parsed = rowSchema.safeParse(row)
    if (!parsed.success || byAgent.has(parsed.data.agent)) {
      continue
    }
    const { agent, state, reason, detail } = parsed.data
    const shared = { agent, ...(detail ? { detail } : {}) }
    byAgent.set(
      agent,
      state === 'refused'
        ? { ...shared, state, ...(reason ? { reason } : {}) }
        : { ...shared, state }
    )
  }
  return byAgent
}
