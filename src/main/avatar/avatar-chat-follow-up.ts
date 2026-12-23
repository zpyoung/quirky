import type { InboxItemInput } from '../../shared/avatar/avatar-types'

export type AvatarChatReportWait = {
  sessionId: string
  messageId: string
  requestedAt: number
  queuedMessageId?: string
}

const waiting = new Map<string, AvatarChatReportWait>()

/** Waits for one report from this message, replacing any earlier wait on the same chat. */
export function waitForAvatarChatReport(
  sessionId: string,
  messageId: string,
  requestedAt: number
): AvatarChatReportWait {
  const wait = { sessionId, messageId, requestedAt }
  waiting.set(sessionId, wait)
  return wait
}

/** The avatar's outstanding message on this execution host, if it is still waiting for a report. */
export function pendingAvatarChatReport(sessionId: string): AvatarChatReportWait | null {
  return waiting.get(sessionId) ?? null
}

/** Ends only this wait, without discarding a newer message sent while its report was being read. */
export function endAvatarChatReportWait(wait: AvatarChatReportWait): void {
  if (waiting.get(wait.sessionId) === wait) {
    waiting.delete(wait.sessionId)
  }
}

/** A report wakes the avatar, but is never a question or notification for the person. */
export function isAvatarChatReport(item: Pick<InboxItemInput, 'kind' | 'source'>): boolean {
  return item.kind === 'finished' && item.source.kind === 'agent-session'
}
