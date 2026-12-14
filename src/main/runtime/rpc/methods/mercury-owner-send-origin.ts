import {
  mercuryDispatchOrigins,
  type MercuryMessageBody
} from '../../../mercury/mercury-dispatch-origins'
import { getMercuryProfiles } from '../../../mercury/mercury-profiles-host'
import type { RpcContext } from '../core'
import { hasUserTransportProvenance } from '../user-transport-provenance'

/**
 * Marks a message you sent from Quirky or the phone as yours, under the id the host dispatches it
 * with and for exactly this text, before it can reach a Mercury chat. A local script, another
 * agent or the model never gets this mark, so what they send to a Mercury chat is refused instead
 * of billed as your turn. A card keeps the mark of the send that queued it, or of your last edit.
 */
export function markMercuryOwnerSend(
  context: Pick<RpcContext, 'caller' | 'clientKind'>,
  target: { sessionId: string; messageId: string; body: MercuryMessageBody }
): void {
  if (getMercuryProfiles() && hasUserTransportProvenance(context.caller, context.clientKind)) {
    mercuryDispatchOrigins.mark(target, { kind: 'owner' })
  }
}
