import { structuredAgentSessionPaneKey } from '../structured-agent-session-projection'

// Older desktops recognize the structured-pane prefix and still show these asks globally.
const NATIVE_CHAT_ASK_TAB_PREFIX = 'structured-agent-session-ask-'

export function nativeChatAskPaneKey(sessionId: string): string {
  return structuredAgentSessionPaneKey(`${NATIVE_CHAT_ASK_TAB_PREFIX}${sessionId}`, sessionId)
}

export function isNativeChatAskPaneKey(paneKey: string): boolean {
  return paneKey.startsWith(NATIVE_CHAT_ASK_TAB_PREFIX)
}
