import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
import { revealTerminalPane } from '@/lib/reveal-terminal-pane'
import { activateStructuredAgentSessionById } from '@/lib/structured-agent-session-tab-activation'
import { parseExecutionHostId } from '../../../../shared/execution-host'
import { parsePaneKey } from '../../../../shared/stable-pane-id'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { activateWorkspaceKey } from './workstream-context-docs'

export function openWorkstreamSession(session: WorkstreamMemberSession): void {
  const scope = parseWorkspaceKey(session.workspaceKey)
  const host = parseExecutionHostId(session.hostId)
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : session.workspaceKey
  if (session.sessionId !== session.paneKey) {
    if (activateWorkspaceKey(session.workspaceKey, session.hostId)) {
      activateStructuredAgentSessionById({
        worktreeId,
        sessionId: session.sessionId,
        target:
          host?.kind === 'runtime'
            ? { kind: 'environment', environmentId: host.environmentId }
            : undefined
      })
    }
    return
  }
  const pane = parsePaneKey(session.paneKey)
  if (
    pane &&
    revealTerminalPane({
      worktreeId,
      tabId: pane.tabId,
      leafId: pane.leafId,
      executionHostId: host && host.kind !== 'local' ? host.id : null
    })
  ) {
    return
  }
  activateWorkspaceKey(session.workspaceKey, session.hostId)
}
