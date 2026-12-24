import { remoteRpcContentBudget } from '../../../shared/remote-rpc-content-budget'
import type { RpcContext } from './core'

/**
 * How much file or diff text one reply may carry. Only a paired client's socket limits it: this
 * machine's own window and in-process callers take the whole result.
 */
export function pairedClientContentBudget({
  caller,
  clientKind,
  requestId
}: Pick<RpcContext, 'caller' | 'clientKind' | 'requestId'>): number | undefined {
  return clientKind && caller?.kind !== 'desktop' && requestId
    ? remoteRpcContentBudget(requestId)
    : undefined
}
