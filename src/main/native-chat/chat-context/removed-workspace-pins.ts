import { getStructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-registry'

/** Drops what people pinned for every chat of a workspace. Never throws: a removal goes on without it. */
export function forgetRemovedWorkspacePins(workspaceId: string): void {
  try {
    getStructuredAgentSessionHost()?.chatContext.forgetWorkspace(workspaceId)
  } catch (error) {
    console.warn(`[chat-context] dropping the pins of ${workspaceId} failed:`, error)
  }
}
