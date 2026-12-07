import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../structured-agent-session-projection'

/**
 * The pane the avatar's floor holds anchor to: its own chat. Clients derive it from the avatar's
 * session id to find its holds in the ask registry, whose events carry no request id.
 */
export function avatarFloorPaneKey(sessionId: string): string {
  return structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
}
