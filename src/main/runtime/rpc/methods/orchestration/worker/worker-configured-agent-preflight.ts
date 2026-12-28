import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { isTuiAgent } from '../../../../../../shared/tui-agent-config'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { canonicalPiBoltAgentId } from '../../../../../../shared/rpc-contract/orchestration-worker-start-params'
import { prepareFederationAttachmentWorkerStart } from './worker-start-validation'

type WorkerAgentTarget = { repo?: string; worktree?: string }

export async function resolveWorkerConfiguredAgentParams<T extends { agent?: string }>(
  runtime: QuirkyRuntimeService,
  params: T,
  resolveTarget: () => Promise<WorkerAgentTarget>
): Promise<T> {
  // Canonical Pi-Bolt under either spelling is the registered chat agent itself, never a
  // configured executable alias selector — resolving one could turn it into a terminal agent.
  if (!params.agent || isTuiAgent(params.agent) || canonicalPiBoltAgentId(params.agent)) {
    return params
  }
  const agent = await runtime.resolveOrchestrationAgentLauncherForTarget(
    params.agent,
    await resolveTarget()
  )
  if (!agent) {
    throw new OrchestrationError(
      'agent_unconfigured',
      'A configured single-executable agent alias is required.'
    )
  }
  return { ...params, agent }
}

export async function prepareFederationConfiguredWorkerStart(
  args: Parameters<typeof prepareFederationAttachmentWorkerStart>[0]
) {
  const params = await resolveWorkerConfiguredAgentParams(args.runtime, args.params, async () =>
    args.createsWorktree ? { repo: args.params.repo } : { worktree: args.params.worktree }
  )
  return prepareFederationAttachmentWorkerStart({ ...args, params })
}
