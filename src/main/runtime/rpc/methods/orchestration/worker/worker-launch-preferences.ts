import { z } from 'zod'
import { isTuiAgent } from '../../../../../../shared/tui-agent-config'
import type { WorkerDispatchRow } from '../../../../orchestration/types'
import type { AgentLaunchPreferences } from '../../../../../../shared/agent-session-host-authority'
import { checkAgentLaunchModelPreferences } from '../../../../../../shared/agent-launch-model-preferences'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../../../../shared/protocol-version'
import type { StructuredAgentId } from '../../../../../../shared/agent-session-provider-handle'
import { resolveAgentSessionOptionLaunch } from '../../../../../../shared/agent-session-option-launch'
import {
  canonicalPiBoltAgentId,
  PI_BOLT_WORKER_NAME
} from '../../../../../../shared/rpc-contract/orchestration-worker-start-params'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

export type OrchestrationWorkerLaunchSelection = {
  /** A terminal agent, or canonical Pi-Bolt's registered id for a chat worker. */
  agent: StructuredAgentId | null
  model: string | null
  effort: string | null
}

export type OrchestrationWorkerLaunchReceipt = {
  requested: OrchestrationWorkerLaunchSelection
  effective: OrchestrationWorkerLaunchSelection | null
}

const RecordedLaunchSelection = z.object({
  agent: z.string().nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable()
})
const RecordedLaunch = z.object({
  agent: z.string().nullable().optional(),
  launch: z
    .object({ effective: RecordedLaunchSelection.nullable(), requested: RecordedLaunchSelection })
    .optional(),
  mode: z.object({ effective: z.string().optional() }).optional()
})

export function recordedWorkerLaunch(
  worker: Pick<WorkerDispatchRow, 'start_options'>
): (OrchestrationWorkerLaunchSelection & { structured: boolean }) | undefined {
  const parsed = RecordedLaunch.safeParse(JSON.parse(worker.start_options))
  if (!parsed.success) {
    return undefined
  }
  const selection = parsed.data.launch?.effective ?? parsed.data.launch?.requested
  const agent = selection?.agent ?? parsed.data.agent
  const piBoltAgent = canonicalPiBoltAgentId(agent)
  if (!isTuiAgent(agent) && piBoltAgent === undefined) {
    return undefined
  }
  return {
    agent: piBoltAgent ?? (isTuiAgent(agent) ? agent : null),
    model: selection?.model ?? null,
    effort: selection?.effort ?? null,
    structured: parsed.data.mode?.effective === 'structured'
  }
}

export function createWorkerLaunchReceipt(args: {
  agent: StructuredAgentId | null
  model?: string
  effort?: string
}): OrchestrationWorkerLaunchReceipt {
  const selection = {
    agent: args.agent,
    model: args.model ?? null,
    effort: args.effort ?? null
  }
  return { requested: selection, effective: { ...selection } }
}

export function createPendingWorkerLaunchReceipt(args: {
  agent: StructuredAgentId | null
  model?: string
  effort?: string
}): OrchestrationWorkerLaunchReceipt {
  return {
    requested: {
      agent: args.agent,
      model: args.model ?? null,
      effort: args.effort ?? null
    },
    effective: null
  }
}

export function resolveWorkerLaunchPreferences(args: {
  agent: StructuredAgentId
  openCodeModelLaunchSupported?: boolean
  createsWorktree?: boolean
  model?: string
  effort?: string
}): {
  preferences: AgentLaunchPreferences | undefined
  receipt: OrchestrationWorkerLaunchReceipt
} {
  // Pi-Bolt's model and effort are Pi's, validated through Pi's own launch catalog: the
  // catalog carries no worker-launch gate (any provider model id applies, as in
  // `agent launch`), and an effort outside its thinking levels resolves to nothing
  // applied. The host still validates the pair when it starts the session.
  const piBoltAgent = canonicalPiBoltAgentId(args.agent)
  if (piBoltAgent) {
    if (args.effort && !args.model) {
      throw new OrchestrationError('invalid_argument', '--effort requires --model.')
    }
    const preferences = args.model
      ? { model: args.model, ...(args.effort ? { effort: args.effort } : {}) }
      : undefined
    if (preferences) {
      const resolved = resolveAgentSessionOptionLaunch('pi', preferences, [], false)
      if (
        resolved.appliedValues.model !== preferences.model ||
        resolved.appliedValues.effort !== preferences.effort
      ) {
        throw new OrchestrationError(
          'invalid_argument',
          preferences.effort
            ? `Agent ${PI_BOLT_WORKER_NAME} model ${preferences.model} does not support effort ${preferences.effort}.`
            : `Agent ${PI_BOLT_WORKER_NAME} cannot apply the requested launch preferences.`
        )
      }
    }
    return {
      preferences,
      receipt: createWorkerLaunchReceipt({ agent: piBoltAgent, ...preferences })
    }
  }
  if (!isTuiAgent(args.agent)) {
    throw new OrchestrationError(
      'agent_unconfigured',
      `Agent ${args.agent} has no configured worker launcher.`
    )
  }
  const checked = checkAgentLaunchModelPreferences({ ...args, agent: args.agent })
  if ('refusal' in checked) {
    throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
  }
  const { preferences } = checked
  return {
    preferences,
    receipt: createWorkerLaunchReceipt({ agent: args.agent, ...preferences })
  }
}

export function assertWorkerLaunchPreferencesCreateTerminal(args: {
  terminal?: string
  model?: string
  effort?: string
}): void {
  if (args.terminal && (args.model || args.effort)) {
    throw new OrchestrationError(
      'invalid_argument',
      '--model and --effort cannot be applied when reusing an existing terminal.'
    )
  }
}

export function assertWorkerLaunchPreferencesRuntimeSupported(args: {
  model?: string
  effort?: string
  capabilities?: readonly string[]
  serverName: string
}): void {
  if (
    (args.model || args.effort) &&
    !args.capabilities?.includes(ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY)
  ) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Connected server ${args.serverName} does not support worker model or effort overrides.`
    )
  }
}

export function resolveFederatedWorkerLaunchReceipt(
  remote: OrchestrationWorkerLaunchReceipt | undefined,
  requested: OrchestrationWorkerLaunchReceipt,
  remoteReady: boolean
): OrchestrationWorkerLaunchReceipt {
  if (remote) {
    return remote
  }
  return remoteReady
    ? { requested: requested.requested, effective: { ...requested.requested } }
    : requested
}
