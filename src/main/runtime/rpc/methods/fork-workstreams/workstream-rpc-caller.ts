import type { RuntimeConstructionServices } from '../../../construction/runtime-construction-services'
import { workstreamError, type WorkstreamCaller } from '../../../../fork-workstreams/workstream-escalation-port'
import type { WorkstreamService } from '../../../../fork-workstreams/workstream-service'
import type { RpcContext } from '../../core'
import { resolveBoundaryCaller } from '../../orchestration-session-caller'
import { PublicRpcError } from '../../public-rpc-error'
import { hasUserTransportProvenance } from '../../user-transport-provenance'

// keyed by the root runtime class so mixin layers below QuirkyRuntimeService can look it up
const workstreamServices = new WeakMap<RuntimeConstructionServices, WorkstreamService>()

export function bindWorkstreamService(
  runtime: RuntimeConstructionServices,
  service: WorkstreamService
): void {
  workstreamServices.set(runtime, service)
}

export function requireWorkstreamService(runtime: RuntimeConstructionServices): WorkstreamService {
  const service = workstreamServices.get(runtime)
  if (!service) {
    throw new PublicRpcError(
      'unavailable',
      'runtime_unavailable',
      [],
      undefined,
      'Workstreams are unavailable on this runtime.'
    )
  }
  return service
}
let orchestratorActivityHook: ((workstreamId: string) => void) | null = null

export function setWorkstreamOrchestratorActivityHook(
  hook: ((workstreamId: string) => void) | null
): void {
  orchestratorActivityHook = hook
}

export function notifyWorkstreamOrchestratorActivity(workstreamId: string): void {
  orchestratorActivityHook?.(workstreamId)
}

/** Refuses any call whose transport does not prove a person; an agent's own session claim never does. */
export function assertUserTransport(context: RpcContext): void {
  if (!hasUserTransportProvenance(context.caller, context.clientKind)) {
    throw workstreamError('caller_not_allowed', 'Only the user can do this.', { role: 'agent' })
  }
}

/**
 * The verified orchestration session behind a call; a self-declared hint never counts. The
 * dispatcher resolves the session caller for orchestration methods only, so any other method
 * verifies the claimed session itself with the same resolver the workstream boundary uses.
 */
export async function resolveWorkstreamCaller(
  context: Pick<
    RpcContext,
    'orchestrationCaller' | 'orchestrationCompatibilityEvidence' | 'runtime' | 'pairedDeviceId'
  >,
  method: string,
  params: unknown
): Promise<WorkstreamCaller> {
  if (context.orchestrationCaller) {
    return { agentSessionId: context.orchestrationCaller.sessionId }
  }
  const evidence = context.orchestrationCompatibilityEvidence
  if (evidence?.agentSessionId === undefined) {
    return { agentSessionId: null }
  }
  const caller = await resolveBoundaryCaller(
    context.runtime,
    {
      id: `workstream-${method}`,
      authToken: '',
      method,
      params,
      orchestrationCompatibilityEvidence: evidence
    },
    context.pairedDeviceId === undefined ? undefined : { pairedDeviceId: context.pairedDeviceId }
  )
  return { agentSessionId: caller?.sessionId ?? null }
}

/** The answer to a decision is the user's: neither the orchestrator nor the liaison may give it. */
export async function resolveUserDecisionCaller(
  context: RpcContext,
  method: string,
  params: unknown
): Promise<WorkstreamCaller> {
  const caller = await resolveWorkstreamCaller(context, method, params)
  if (requireWorkstreamService(context.runtime).orchestratedWorkstreamId(caller) !== null) {
    throw new PublicRpcError(
      'unauthorized',
      'agent_cannot_answer_decision',
      [],
      undefined,
      'A decision is answered by the user, never by an orchestrator or a liaison.'
    )
  }
  if (!hasUserTransportProvenance(context.caller, context.clientKind)) {
    throw new PublicRpcError(
      'unauthorized',
      'agent_cannot_answer_decision',
      [],
      undefined,
      'A decision is answered by the user in the Quirky app.'
    )
  }
  return caller
}
