import { isRemoteRuntimePtyId } from '../../../shared/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../shared/ssh-pty-id'
import { isTerminalLeafId } from '../../../shared/stable-pane-id'
import type { RuntimeLeafRecord } from '../runtime-terminal-state-records'
import type { AgentMentionTerminalPane } from './agent-mention-terminal-pings'

export type AgentMentionPaneLeaf = Pick<
  RuntimeLeafRecord,
  | 'tabId'
  | 'leafId'
  | 'worktreeId'
  | 'ptyId'
  | 'connected'
  | 'writable'
  | 'lastAgentStatus'
  | 'lastAgentStatusObservedLive'
>

/**
 * Panes on this host that a ping can be typed into: a writable local PTY whose agent the host has
 * identified and has seen live. Unknown identity is not a target, so `agentOf` must not read titles.
 */
export function listAgentMentionTerminalPanes<TLeaf extends AgentMentionPaneLeaf>(ports: {
  leaves: Iterable<TLeaf>
  handleOf: (leaf: TLeaf) => string
  agentOf: (leaf: TLeaf, ptyId: string) => string | null | undefined
  nameOf: (leaf: TLeaf) => string | null
}): AgentMentionTerminalPane[] {
  const panes: AgentMentionTerminalPane[] = []
  for (const leaf of ports.leaves) {
    const { ptyId, lastAgentStatus: status } = leaf
    if (
      !ptyId ||
      !leaf.connected ||
      !leaf.writable ||
      !isTerminalLeafId(leaf.leafId) ||
      isRemoteRuntimePtyId(ptyId) ||
      parseAppSshPtyId(ptyId) !== null ||
      !leaf.lastAgentStatusObservedLive ||
      status === null
    ) {
      continue
    }
    const agent = ports.agentOf(leaf, ptyId)
    if (!agent) {
      continue
    }
    panes.push({
      terminalHandle: ports.handleOf(leaf),
      tabId: leaf.tabId,
      leafId: leaf.leafId,
      ptyId,
      agent,
      status,
      name: ports.nameOf(leaf),
      workspaceId: leaf.worktreeId
    })
  }
  return panes
}
