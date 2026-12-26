import type { AgentSessionWorkspaceKind } from '../../../../shared/agent-session-record'
import { resolveAgentSessionLaunchDirectory } from '../../../runtime/agent-session-launch-directory'
import type { StructuredAgentSessionHostDeps } from '../../agent-session-wire/structured-agent-session-host-types'

/** The directory a chat's agent launches in on this host; null when the host has none, and for a
 *  delegated task: it changes nothing here, and what others change isn't its doing. */
export async function hostTurnWorkspace(
  {
    store,
    resolveWorkspacePath
  }: Pick<StructuredAgentSessionHostDeps, 'store' | 'resolveWorkspacePath'>,
  sessionId: string
): Promise<{ directory: string; kind: AgentSessionWorkspaceKind } | null> {
  const record = store.getRecord(sessionId)
  if (!record || record.peerOf?.task || !resolveWorkspacePath) {
    return null
  }
  return {
    directory: await resolveAgentSessionLaunchDirectory({ store, resolveWorkspacePath }, record),
    kind: record.location.workspaceKind
  }
}
