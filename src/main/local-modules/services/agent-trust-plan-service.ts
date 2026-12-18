import { z } from 'zod'
import { localModuleServiceDescriptor } from '../../../shared/local-modules/services'
import { sharedWorkerRouter } from '../worker-router'
import type { ServiceDefinition } from '../service-router'

const MAX_TRUSTED_ENTRIES = 100_000

const AgentTrustPlanInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('append-folder'),
    workspacePath: z.string(),
    trusted: z
      .array(z.object({ path: z.string(), canonicalPath: z.string() }))
      .max(MAX_TRUSTED_ENTRIES)
  }),
  z.object({ kind: z.literal('cursor-slug'), workspacePath: z.string() })
])

const AgentTrustPlanResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('append-folder'),
    add: z.boolean(),
    next: z.array(z.string()).max(MAX_TRUSTED_ENTRIES + 1)
  }),
  z.object({ kind: z.literal('cursor-slug'), slug: z.string() })
])

export type AgentTrustPlanInput = z.infer<typeof AgentTrustPlanInputSchema>
export type AgentTrustPlanResult = z.infer<typeof AgentTrustPlanResultSchema>

/**
 * Decides what a trust preflight writes. `append-folder` says whether the canonical
 * workspace is missing from an agent's trusted list and returns the list to persist
 * (existing paths untouched, workspace appended). `cursor-slug` names Cursor's per-project
 * trust directory. The caller canonicalizes paths and owns every read and write.
 */
export function planAgentTrustInstalled(input: AgentTrustPlanInput): AgentTrustPlanResult {
  if (input.kind === 'cursor-slug') {
    return {
      kind: 'cursor-slug',
      slug: input.workspacePath
        .replace(/[^a-zA-Z0-9]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '')
    }
  }
  const paths = input.trusted.map((entry) => entry.path)
  if (input.trusted.some((entry) => entry.canonicalPath === input.workspacePath)) {
    return { kind: 'append-folder', add: false, next: paths }
  }
  return { kind: 'append-folder', add: true, next: [...paths, input.workspacePath] }
}

export const agentTrustPlanService: ServiceDefinition<AgentTrustPlanInput, AgentTrustPlanResult> = {
  descriptor: localModuleServiceDescriptor('agent.trust.plan.v1'),
  input: AgentTrustPlanInputSchema,
  output: AgentTrustPlanResultSchema,
  outputLabel: 'agent trust plan',
  installed: planAgentTrustInstalled
}

/** Plans on the active worker, or the installed planner when none is staged. */
export function routeAgentTrustPlan(
  input: AgentTrustPlanInput
): AgentTrustPlanResult | Promise<AgentTrustPlanResult> {
  return sharedWorkerRouter().route(agentTrustPlanService, input)
}

/** Plans on the active worker and falls back once to the installed planner if it fails. */
export async function planAgentTrustRouted(
  input: AgentTrustPlanInput
): Promise<AgentTrustPlanResult> {
  try {
    return await routeAgentTrustPlan(input)
  } catch {
    return planAgentTrustInstalled(input)
  }
}
