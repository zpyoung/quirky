import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { StructuredTurnMailNotice } from '../../../../../native-chat/agent-session-wire/structured-agent-session-host-current-work'
import type { OrchestrationSessionCaller } from '../../../../orchestration/orchestration-caller-identity'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

type StructuredTurnMailAudience = Pick<StructuredTurnMailNotice, 'notice'> & {
  revalidate: () => void
}

export function readStructuredTurnMailAudience(
  caller: OrchestrationSessionCaller | undefined
): StructuredTurnMailAudience | undefined {
  const host = caller ? getStructuredAgentSessionHost() : undefined
  if (!host || !caller) {
    return undefined
  }
  const { sessionId } = caller
  const bound = host.readRunningMailNotice(sessionId)
  if (
    !bound ||
    (!bound.notice.mailbox.startsWith('run:') && !bound.notice.mailbox.startsWith('dispatch:'))
  ) {
    return undefined
  }
  return {
    notice: bound.notice,
    revalidate: () => {
      const current =
        getStructuredAgentSessionHost() === host ? host.readRunningMailNotice(sessionId) : undefined
      if (
        current?.epoch !== bound.epoch ||
        current.turnItemId !== bound.turnItemId ||
        current.notice.mailbox !== bound.notice.mailbox ||
        current.notice.consumerGeneration !== bound.notice.consumerGeneration
      ) {
        throw new OrchestrationError(
          'consumer_fenced',
          'The structured turn that requested this mailbox check has changed. Run a new check from the current turn.'
        )
      }
    }
  }
}

export function assertStructuredTurnMailAudience(
  audience: StructuredTurnMailAudience | undefined,
  mailbox: string,
  consumerGeneration?: number
): void {
  const notice = audience?.notice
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
