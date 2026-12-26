import type { RuntimeStatus } from '../../shared/runtime-types'
import type { HandlerContext } from '../dispatch'
import { RuntimeClientError } from '../runtime/types'

/** Asks the host before a request it may not know; answers what else it can do. */
export async function requireLoopCapability(
  { client }: Pick<HandlerContext, 'client'>,
  capability: string,
  /** What the person reads when the host doesn't have it. */
  reason: string
): Promise<readonly string[]> {
  const status = await client.call<RuntimeStatus>('status.get')
  const capabilities = status.result.capabilities ?? []
  if (!capabilities.includes(capability)) {
    throw new RuntimeClientError('incompatible_runtime', reason)
  }
  return capabilities
}
