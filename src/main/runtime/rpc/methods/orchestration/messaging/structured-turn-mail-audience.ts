import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { OrchestrationSessionCaller } from '../../../../orchestration/orchestration-caller-identity'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrchestrationMailNotice } from '../../../../../../shared/agent-session-message-source'

export function readStructuredTurnMailAudience(
  caller: OrchestrationSessionCaller | undefined
): OrchestrationMailNotice | undefined {
  const notice = caller
    ? getStructuredAgentSessionHost()?.readRunningMailNotice(caller.sessionId)
    : undefined
  return notice?.mailbox.startsWith('run:') || notice?.mailbox.startsWith('dispatch:')
    ? notice
    : undefined
}

export function assertStructuredTurnMailAudience(
  notice: OrchestrationMailNotice | undefined,
  mailbox: string,
  consumerGeneration?: number
): void {
  if (
    notice &&
    (notice.mailbox !== mailbox ||
      (notice.consumerGeneration !== undefined && notice.consumerGeneration !== consumerGeneration))
  ) {
    throw new OrchestrationError(
      'consumer_fenced',
      'This turn was notified about a different mailbox or a replaced mailbox binding. End the turn before checking another mailbox.'
    )
  }
}
