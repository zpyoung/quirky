import { z } from 'zod'
import {
  AGENT_CLI_UPDATE_AGENTS,
  AGENT_CLI_UPDATE_INSTRUCTIONS
} from '../../../shared/agent-cli-update'
import { localModuleServiceDescriptor } from '../../../shared/local-modules/services'
import { AGENT_CLI_UPDATE_DEFINITIONS } from '../../agent-cli-update/agent-cli-update-plans'
import { sharedWorkerRouter } from '../worker-router'
import type { ServiceDefinition } from '../service-router'

const AgentCliUpdatePlanInputSchema = z.object({
  agent: z.enum(AGENT_CLI_UPDATE_AGENTS),
  installedVersion: z.string(),
  homebrew: z.object({ keg: z.string(), cask: z.boolean() }).nullable()
})

const AgentCliUpdatePlanResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('update'), args: z.array(z.string()).max(8) }),
  z.object({ kind: z.literal('command'), command: z.string() }),
  z.object({ kind: z.literal('instructions'), url: z.string() })
])

export type AgentCliUpdatePlanInput = z.infer<typeof AgentCliUpdatePlanInputSchema>
export type AgentCliUpdatePlanResult = z.infer<typeof AgentCliUpdatePlanResultSchema>

const ALLOWED_UPDATE_ARGS: readonly (readonly string[])[] = [
  ['update'],
  ['upgrade'],
  ['update', '--yes']
]

function homebrewCommand(homebrew: { keg: string; cask: boolean }): string {
  return `brew upgrade ${homebrew.cask ? '--cask ' : ''}${homebrew.keg}`
}

/**
 * Chooses how an installed agent CLI is updated: Homebrew's own upgrade for brew-managed
 * installs, the agent's updater arguments for versions that have one, or a docs link
 * otherwise. The caller owns running the process.
 */
export function planAgentCliUpdateInstalled(
  input: AgentCliUpdatePlanInput
): AgentCliUpdatePlanResult {
  if (input.homebrew) {
    return { kind: 'command', command: homebrewCommand(input.homebrew) }
  }
  const definition = AGENT_CLI_UPDATE_DEFINITIONS[input.agent].plan
  const plan = typeof definition === 'function' ? definition(input.installedVersion) : definition
  return plan.kind === 'update' ? { kind: 'update', args: [...plan.args] } : plan
}

/**
 * True when a service answer may be acted on: updater arguments come from the installed
 * allowlist, the only shell command is the installed Homebrew one, and links are the
 * installed docs pages.
 */
export function isAcceptableAgentCliUpdatePlan(
  input: AgentCliUpdatePlanInput,
  plan: AgentCliUpdatePlanResult
): boolean {
  if (input.homebrew) {
    return plan.kind === 'command' && plan.command === homebrewCommand(input.homebrew)
  }
  switch (plan.kind) {
    case 'update':
      return ALLOWED_UPDATE_ARGS.some(
        (allowed) =>
          allowed.length === plan.args.length && allowed.every((arg, i) => arg === plan.args[i])
      )
    case 'instructions':
      return Object.values<string>(AGENT_CLI_UPDATE_INSTRUCTIONS).includes(plan.url)
    case 'command':
      return false
  }
}

export const agentCliUpdatePlanService: ServiceDefinition<
  AgentCliUpdatePlanInput,
  AgentCliUpdatePlanResult
> = {
  descriptor: localModuleServiceDescriptor('agent.cli-update-plan.v1'),
  input: AgentCliUpdatePlanInputSchema,
  output: AgentCliUpdatePlanResultSchema,
  outputLabel: 'agent CLI update plan',
  installed: planAgentCliUpdateInstalled
}

/** Plans on the active worker, or the installed planner when none is staged. */
export function routeAgentCliUpdatePlan(
  input: AgentCliUpdatePlanInput
): AgentCliUpdatePlanResult | Promise<AgentCliUpdatePlanResult> {
  return sharedWorkerRouter().route(agentCliUpdatePlanService, input)
}

/**
 * Plans on the active worker. A failed or unacceptable answer falls back once to the installed
 * planner, so a worker can never introduce spawn arguments outside the allowlist.
 */
export async function planAgentCliUpdateRouted(
  input: AgentCliUpdatePlanInput
): Promise<AgentCliUpdatePlanResult> {
  try {
    const plan = await routeAgentCliUpdatePlan(input)
    if (isAcceptableAgentCliUpdatePlan(input, plan)) {
      return plan
    }
  } catch {
    // the installed planner answers below
  }
  return planAgentCliUpdateInstalled(input)
}
