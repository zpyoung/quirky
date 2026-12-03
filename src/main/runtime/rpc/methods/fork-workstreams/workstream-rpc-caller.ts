import type { WorkstreamCaller } from '../../../../fork-workstreams/workstream-escalation-port'
import type { RpcContext } from '../../core'
import { resolveBoundaryCaller } from '../../orchestration-session-caller'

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
