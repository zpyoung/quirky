import type { InboxItemInput } from '../../shared/avatar/avatar-types'

export type AvatarChatReportWait = {
  agentKey: string
  messageId: string
  requestedAt: number
  queuedMessageId?: string
  /** The finish-report header a launch prompt carried, which a chat may still send as a ping. */
  reportId?: string
}

const waiting = new Map<string, Set<AvatarChatReportWait>>()

/** Waits for one report, replacing earlier waits unless the caller retains outstanding jobs. */
export function waitForAvatarChatReport(
  agentKey: string,
  messageId: string,
  requestedAt: number,
  options: { retainEarlier?: boolean; reportId?: string } = {}
): AvatarChatReportWait {
  const wait: AvatarChatReportWait = {
    agentKey,
    messageId,
    requestedAt,
    ...(options.reportId === undefined ? {} : { reportId: options.reportId })
  }
  const reports =
    (options.retainEarlier ? waiting.get(agentKey) : undefined) ?? new Set<AvatarChatReportWait>()
  const earlier = [...reports].find((report) => report.messageId === messageId)
  if (earlier !== undefined) {
    reports.delete(earlier)
  }
  reports.add(wait)
  waiting.set(agentKey, reports)
  return wait
}

/** The addressed outstanding message, or the most recently registered one when no ID is given. */
export function pendingAvatarChatReport(
  agentKey: string,
  messageId?: string
): AvatarChatReportWait | null {
  const reports = pendingAvatarChatReports(agentKey)
  return messageId === undefined
    ? (reports.at(-1) ?? null)
    : (reports.find((wait) => wait.messageId === messageId) ?? null)
}

/** Outstanding reports in registration order, without exposing the host's mutable registry. */
export function pendingAvatarChatReports(agentKey: string): AvatarChatReportWait[] {
  return [...(waiting.get(agentKey)?.values() ?? [])]
}

/** Ends only this wait, without discarding a newer message sent while its report was being read. */
export function endAvatarChatReportWait(wait: AvatarChatReportWait): void {
  const reports = waiting.get(wait.agentKey)
  // queued chat handoffs can change the message ID without replacing the wait
  if (reports?.delete(wait) === true) {
    if (reports.size === 0) {
      waiting.delete(wait.agentKey)
    }
  }
}

/** A chat that pinged its own finish report has reported; its turn end must not report again. */
export function endAvatarChatReportWaitByReport(agentKey: string, reportId: string): void {
  const reported = pendingAvatarChatReports(agentKey).filter((wait) => wait.reportId === reportId)
  for (const wait of reported) {
    endAvatarChatReportWait(wait)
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
    (item.source.kind === 'agent-session' ||
      item.source.kind === 'terminal' ||
      item.source.kind === 'terminal-question')
  )
}
