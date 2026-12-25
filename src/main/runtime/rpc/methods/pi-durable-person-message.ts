import { piDurablePersonMessages } from '../../../pi-durable/durable-person-messages'
import type { RpcContext } from '../core'
import {
  hasRuntimePairedProvenance,
  hasUserTransportProvenance
} from '../user-transport-provenance'

/**
 * Notes who wrote a message, so that a paid model may answer a person's without the opt-in that
 * unattended work needs. A desktop paired with this host counts, since a host without a window has
 * no other person; a shell on the host does not, because an agent's shell looks the same.
 */
export function notePiDurableMessageWriter(
  context: Pick<RpcContext, 'caller' | 'clientKind' | 'orchestrationCompatibilityEvidence'>,
  sessionId: string,
  messageId: string
): void {
  const { caller, clientKind, orchestrationCompatibilityEvidence: evidence } = context
  const isPersons =
    hasUserTransportProvenance(caller, clientKind) || hasRuntimePairedProvenance(caller, clientKind)
  piDurablePersonMessages.note(sessionId, messageId, isPersons && !evidence?.agentSessionId)
}
