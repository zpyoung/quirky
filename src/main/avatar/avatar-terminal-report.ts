import { formatQuirkySessionAddress, isQuirkySessionId } from '../../shared/quirky-session-address'
import type { AvatarChatReportWait } from './avatar-chat-follow-up'
import { currentAvatarSessionId } from './avatar-session-identity'

const REPORT_PREFIX = '[avatar-terminal-report:'

/** Adds a one-way finish signal for local terminal agents whose lifecycle hooks may be missing. */
export function avatarTerminalReportPrompt(text: string, wait: AvatarChatReportWait): string {
  const sessionId = currentAvatarSessionId()
  if (sessionId === null || !isQuirkySessionId(sessionId)) {
    return text
  }
  const address = formatQuirkySessionAddress(sessionId)
  return `${text}\n\nIf you are running in a terminal, send a finish report after this job and its required child/background work are finished, before ending your turn. Run: quirky chat ping ${address} --text "${REPORT_PREFIX}${wait.messageId}] YOUR RESULT". Replace YOUR RESULT with your result, any PR link, and what should happen next. Do not use an ask or wait for an acknowledgement. If you are running in a chat, finish normally; the host reports your result.`
}

/** Reads only the explicit report header, leaving ordinary agent pings alone. */
export function readAvatarTerminalReport(
  text: string
): { messageId: string; result: string } | null {
  if (!text.startsWith(REPORT_PREFIX)) {
    return null
  }
  const end = text.indexOf(']', REPORT_PREFIX.length)
  if (end === -1) {
    return null
  }
  const messageId = text.slice(REPORT_PREFIX.length, end)
  const result = text.slice(end + 1).trim()
  return messageId.length > 0 && result.length > 0 ? { messageId, result } : null
}
