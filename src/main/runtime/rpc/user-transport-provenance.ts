import type { RpcContext } from './core'
import type { RpcCallerIdentity } from './rpc-caller-identity'

/**
 * Whether the transport itself proves a person is behind the call: the desktop UI or their paired
 * phone. A CLI over a pairing code is also a paired device but pairs with the runtime scope, so
 * only the mobile scope counts. An agent's CLI or terminal never qualifies, whatever its params
 * claim.
 */
export function hasUserTransportProvenance(
  caller: RpcCallerIdentity | undefined,
  clientKind: RpcContext['clientKind']
): boolean {
  return caller?.kind === 'desktop' || (caller?.kind === 'paired-device' && clientKind === 'mobile')
}
