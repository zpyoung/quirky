import { mercuryDispatchOrigins } from '../../../mercury/mercury-dispatch-origins'
import { getMercuryProfiles } from '../../../mercury/mercury-profiles-host'
import type { RpcContext } from '../core'
import { hasUserTransportProvenance } from '../user-transport-provenance'

/**
 * Marks a message you sent from Quirky or the phone as yours, under the id the host dispatches it
 * with, before it can reach a Mercury chat. A local script, another agent or the model never gets
 * this mark, so what they send to a Mercury chat is refused instead of billed as your turn.
 */
export function markMercuryOwnerSend(
  context: Pick<RpcContext, 'caller' | 'clientKind'>,
  clientOperationId: string
): void {
  if (getMercuryProfiles() && hasUserTransportProvenance(context.caller, context.clientKind)) {
    mercuryDispatchOrigins.mark(clientOperationId, { kind: 'owner' })
  }
}
