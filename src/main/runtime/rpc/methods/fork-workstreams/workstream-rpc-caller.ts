import type { WorkstreamCaller } from '../../../../fork-workstreams/workstream-escalation-port'
import { getWorkstreamWorkerHooks } from '../../../orchestration/workstream-worker-hooks'
import type { RpcContext } from '../../core'
import { resolveBoundaryCaller } from '../../orchestration-session-caller'

/**
 * The verified orchestration session behind a call; a self-declared hint never counts. The
 * dispatcher resolves the session caller for orchestration methods only, so any other method
 * verifies the claimed session itself with the same resolver the workstream boundary uses.
 *
 * A claim naming a workstream's orchestrator or liaison that fails to verify is refused with its
 * reason rather than read as the user. Any other agent session reads as the user when its claim
 * fails, as it would if verified, since it holds no workstream role.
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
  const verify = () =>
    resolveBoundaryCaller(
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
  const claimed: unknown = evidence.agentSessionId
  const holdsWorkstreamRole =
    typeof claimed === 'string' &&
    getWorkstreamWorkerHooks().workstreamForOrchestratorSession(claimed) !== null
  const caller = holdsWorkstreamRole ? await verify() : await verify().catch(() => undefined)
  return { agentSessionId: caller?.sessionId ?? null }
}
