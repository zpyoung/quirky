// A chat's one send slot: the pending entry that draws a message as sending and keeps any other send
// of that chat out until it settles.

import type { AgentJournalSkillRef } from '../../../../shared/agent-session-journal-types'
import { createStructuredAgentSessionOperationId } from '../../../../shared/structured-agent-session-mutation'
import {
  structuredAgentSessionSendBody,
  type StructuredAgentSessionAttachment
} from '../../../../shared/structured-agent-session-send-mutation'
import type {
  StructuredAgentSessionSendOutcome,
  StructuredAgentSessionSent
} from './structured-agent-session-send-runtime'
import { createBrowserUuid } from '@/lib/browser-uuid'
import {
  holdResendOfUnconfirmedSend,
  isUnconfirmedSendOf,
  unconfirmedSendFor
} from './structured-agent-session-unconfirmed-sends'
import {
  getStructuredAgentSessionContinuation,
  getStructuredAgentSessionPendingSends,
  publishStructuredAgentSessionSends,
  structuredAgentSessionSendOut,
  type StructuredAgentSessionPendingSend
} from './structured-agent-session-pending-sends'

export type StructuredAgentSessionSendInput = {
  sessionId: string
  text: string
  attachments?: readonly StructuredAgentSessionAttachment[]
  /** Asks the host to hold it as a card while the agent works; decided once, at the send. */
  delivery?: 'queue-if-active'
  queuedAgent?: string
  /** The composer's model and effort for the turn it starts, read once at the send. */
  options?: Readonly<Record<string, string>>
  /** The caller keeps the text if it comes back, instead of the chat's composer. */
  callerKeepsText?: true
  usageLimitContinuationOfTurnItemId?: string
  continuationScope?: string
  /** Skills picked from the menu, by file; only to a host that takes them. */
  skills?: readonly AgentJournalSkillRef[]
  /** Made while the chat read Stopping: drawn after that turn until the host records it. */
  sentWhileStopping?: true
  onAdmitted?: (sent: StructuredAgentSessionSent) => void
  now?: number
}

export type StructuredAgentSessionSendRequest = Pick<
  StructuredAgentSessionSendInput,
  | 'callerKeepsText'
  | 'usageLimitContinuationOfTurnItemId'
  | 'continuationScope'
  | 'skills'
  | 'queuedAgent'
  | 'options'
  | 'onAdmitted'
> & { steer?: true; onSettled?: (outcome: StructuredAgentSessionSendOutcome) => void }

/**
 * Takes the chat's one send slot, drawn as sending; null while another send of the chat is out.
 * `resendUnconfirmed` lets the message that was handed back unconfirmed go out again under its own
 * id, for a host that answers a resent id from its record. Without it, an identical resend is held
 * for a while instead (see `holdResendOfUnconfirmedSend`); any other message goes out at once.
 */
export function takeStructuredAgentSessionSendSlot(
  input: StructuredAgentSessionSendInput,
  options: { resendUnconfirmed?: boolean } = {}
): StructuredAgentSessionPendingSend | null {
  if (structuredAgentSessionSendOut(input.sessionId)) {
    return null
  }
  const previous = input.continuationScope
    ? getStructuredAgentSessionContinuation(input.sessionId)
    : undefined
  const replay = previous?.scope === input.continuationScope ? previous : undefined
  if (replay?.closed) {
    return null
  }
  const attachments = input.attachments ?? []
  const body = structuredAgentSessionSendBody(input.text, attachments, input.skills)
  // A continuation replays its own id through its scope, so the lost-send record never holds it.
  const unconfirmed = input.continuationScope ? null : unconfirmedSendFor(input.sessionId)
  // Only the identical message sent the same way is a retry; another one under the recorded id
  // would conflict at the host, so it takes a fresh id and leaves the record to settle.
  const retry = unconfirmed && isUnconfirmedSendOf(unconfirmed, body, input) ? unconfirmed : null
  if (retry && !options.resendUnconfirmed && holdResendOfUnconfirmedSend(retry)) {
    return null
  }
  const resent = options.resendUnconfirmed ? retry?.clientMessageId : undefined
  const entry: StructuredAgentSessionPendingSend = {
    clientMessageId:
      replay?.clientMessageId ??
      resent ??
      createStructuredAgentSessionOperationId(createBrowserUuid),
    sessionId: input.sessionId,
    body,
    previewUris: attachments.map((attachment) => attachment.previewUri),
    queuedAt: input.now ?? Date.now(),
    ...(input.delivery ? { delivery: input.delivery } : {}),
    ...(input.queuedAgent ? { queuedAgent: input.queuedAgent } : {}),
    ...(input.options ? { options: input.options } : {}),
    ...(input.usageLimitContinuationOfTurnItemId
      ? { usageLimitContinuationOfTurnItemId: input.usageLimitContinuationOfTurnItemId }
      : {}),
    ...(input.continuationScope ? { continuationScope: input.continuationScope } : {}),
    ...(input.callerKeepsText ? { callerKeepsText: true as const } : {}),
    ...(input.sentWhileStopping ? { sentWhileStopping: true as const } : {}),
    ...(attachments.some((attachment) => attachment.connectionId)
      ? { imageConnectionIds: attachments.map((attachment) => attachment.connectionId ?? null) }
      : {}),
    phase: 'sending',
    issued: false
  }
  publishStructuredAgentSessionSends(input.sessionId, {
    entries: [...getStructuredAgentSessionPendingSends(input.sessionId), entry],
    // The notice explains text given back to this chat's composer; only its own sends replace it.
    ...(input.callerKeepsText && !input.continuationScope ? {} : { notice: null })
  })
  return entry
}
