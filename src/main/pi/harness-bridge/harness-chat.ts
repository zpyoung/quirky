import type { AgentSessionWorkspaceKind } from '../../../shared/agent-session-record'

/** The chat that asks, as the host knows it; the extension has no say in it. */
export type HarnessChat = {
  host: string
  workspace: string
  workspaceKind: AgentSessionWorkspaceKind
  session: string
}
