import { ISSUE_WORKFLOWS_RUNTIME_CAPABILITY } from '../../shared/issues/workflows/workflow-capability'
import type { RuntimeRpcSuccess } from '../../shared/runtime-rpc-envelope'
import type { HandlerContext } from '../dispatch'
import { RuntimeClientError } from '../runtime-client'
import { createOrchestrationCompatibilityEnvelope } from '../runtime/orchestration-compatibility-envelope'

const OLD_HOST_MESSAGE = 'Update Quirky on this host to use issue workflows'

// a command makes several calls and the host's capabilities do not change between them
const verifiedClients = new WeakSet<object>()

/**
 * Calls one `issues.workflows.*` method after checking the host advertises issue workflows. The
 * orchestration envelope rides along so the host can attribute the call to the agent that made it.
 */
export async function workflowRequest<TResult>(
  ctx: HandlerContext,
  method: string,
  params: unknown
): Promise<RuntimeRpcSuccess<TResult>> {
  if (!verifiedClients.has(ctx.client)) {
    const status = await ctx.client.call<{ capabilities?: string[] }>('status.get')
    if (!status.result.capabilities?.includes(ISSUE_WORKFLOWS_RUNTIME_CAPABILITY)) {
      throw new RuntimeClientError('unavailable', OLD_HOST_MESSAGE)
    }
    verifiedClients.add(ctx.client)
  }
  try {
    return await ctx.client.call<TResult>(
      method,
      params,
      createOrchestrationCompatibilityEnvelope(process.env)
    )
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'ambiguous') {
      // the stable CLI error vocabulary has no `ambiguous`; it is a bad argument the caller can fix
      throw new RuntimeClientError('invalid_argument', error.message, {
        reason: 'ambiguous',
        ...(typeof error.data === 'object' && error.data !== null ? error.data : {})
      })
    }
    throw error
  }
}
