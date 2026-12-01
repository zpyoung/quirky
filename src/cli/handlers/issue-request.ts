import { ISSUES_RUNTIME_CAPABILITY } from '../../shared/rpc-contract/issues-params'
import type { RuntimeRpcSuccess } from '../../shared/runtime-rpc-envelope'
import type { HandlerContext } from '../dispatch'
import { RuntimeClientError } from '../runtime-client'
import { createOrchestrationCompatibilityEnvelope } from '../runtime/orchestration-compatibility-envelope'

const OLD_HOST_MESSAGE =
  'This host runs an older Quirky without Issues; update it, or use `quirky ledger`.'

/**
 * Calls one `issues.*` method after checking the host advertises Issues. The orchestration
 * envelope rides along so the host can attribute the call to the agent session that made it.
 */
export async function issueRequest<TResult>(
  ctx: HandlerContext,
  method: string,
  params: unknown
): Promise<RuntimeRpcSuccess<TResult>> {
  const status = await ctx.client.call<{ capabilities?: string[] }>('status.get')
  if (!status.result.capabilities?.includes(ISSUES_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError('unavailable', OLD_HOST_MESSAGE)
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
