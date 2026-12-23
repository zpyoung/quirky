import type { InboxItemInput } from '../../shared/avatar/avatar-types'

export type AvatarChatReportWait = {
  agentKey: string
  messageId: string
  requestedAt: number
  queuedMessageId?: string
}

const waiting = new Map<string, AvatarChatReportWait>()

/** Waits for one report from this message, replacing any earlier wait on the same agent. */
export function waitForAvatarChatReport(
  agentKey: string,
  messageId: string,
  requestedAt: number
): AvatarChatReportWait {
  const wait = { agentKey, messageId, requestedAt }
  waiting.set(agentKey, wait)
  return wait
}

/** The avatar's outstanding message on this execution host, if it is still waiting for a report. */
export function pendingAvatarChatReport(agentKey: string): AvatarChatReportWait | null {
  return waiting.get(agentKey) ?? null
}

/** Ends only this wait, without discarding a newer message sent while its report was being read. */
export function endAvatarChatReportWait(wait: AvatarChatReportWait): void {
  if (waiting.get(wait.agentKey) === wait) {
    waiting.delete(wait.agentKey)
  }
}

/** Names a terminal by its handle, or by a launch's reserved pane before its handle exists. */
export function avatarTerminalReportKey(address: string): string {
  return `terminal-${address}`
}

/** A report wakes the avatar, but is never a question or notification for the person. */
export function isAvatarChatReport(item: Pick<InboxItemInput, 'kind' | 'source'>): boolean {
  return (
    item.kind === 'finished' &&
    (item.source.kind === 'agent-session' || item.source.kind === 'terminal')
  )
}
