import type { AgentStatus } from '../../../shared/agent-detection'
import type { AgentStatusState } from '../../../shared/agent-status-types'
import { isRemoteRuntimePtyId } from '../../../shared/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../shared/ssh-pty-id'
import { isTerminalLeafId, makePaneKey } from '../../../shared/stable-pane-id'
import type { WorkspaceSessionState } from '../../../shared/workspace-session-state-types'
import type { TerminalPaneLayoutNode } from '../../../shared/terminal-tab-types'
import { worktreeIdsEqual } from '../../../shared/worktree/id'
import type { RuntimeLeafRecord, RuntimePtyWorktreeRecord } from '../runtime-terminal-state-records'
import { resolveTerminalSessionWorktreeId } from '../runtime-worktree-path-identity'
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
 * identified from hook, process or launch evidence, and has seen running, through a live title
 * status or, for an agent whose titles are off, through `reportedStateOf`. Unknown identity is not
 * a target, so `agentOf` must not read titles; a title is only ever liveness and status.
 */
export function listAgentMentionTerminalPanes<TLeaf extends AgentMentionPaneLeaf>(ports: {
  leaves: Iterable<TLeaf>
  handleOf: (leaf: TLeaf) => string
  ptyOf: (
    ptyId: string
  ) =>
    | Pick<
        RuntimePtyWorktreeRecord,
        'incarnationId' | 'worktreeId' | 'worktreeInferredFromCwd' | 'connected'
      >
    | undefined
  ownedSessionOf: (worktreeId: string) => WorkspaceSessionState | null
  agentOf: (leaf: TLeaf, ptyId: string) => string | null | undefined
  /**
   * Whether evidence other than the title shows the agent running now (launch authority, a
   * confirmed process, a hook turn in progress), with the status hooks report if any. Null: not live.
   */
  reportedStateOf: (
    leaf: TLeaf,
    ptyId: string,
    agent: string
  ) => { status: AgentStatus | null } | null
  /**
   * Asks the host to confirm which agent process runs in the pane, so a later listing can name it.
   * Called for every pane that shows an agent; the host decides whether a probe is worth it.
   */
  confirmAgentProcess?: (leaf: TLeaf, ptyId: string) => void
  nameOf: (leaf: TLeaf) => string | null
}): AgentMentionTerminalPane[] {
  const panes: AgentMentionTerminalPane[] = []
  for (const leaf of ports.leaves) {
    const { ptyId } = leaf
    if (
      !ptyId ||
      !leaf.connected ||
      !leaf.writable ||
      !isTerminalLeafId(leaf.leafId) ||
      !leaf.tabId ||
      leaf.tabId.includes(':') ||
      isRemoteRuntimePtyId(ptyId) ||
      parseAppSshPtyId(ptyId) !== null
    ) {
      continue
    }
    const titleStatus = leaf.lastAgentStatusObservedLive ? leaf.lastAgentStatus : null
    const agent = ports.agentOf(leaf, ptyId)
    if (agent || titleStatus !== null) {
      ports.confirmAgentProcess?.(leaf, ptyId)
    }
    if (!agent) {
      continue
    }
    const reported = titleStatus === null ? ports.reportedStateOf(leaf, ptyId, agent) : null
    if (titleStatus === null && reported === null) {
      continue
    }
    const paneKey = makePaneKey(leaf.tabId, leaf.leafId)
    const pty = ports.ptyOf(ptyId)
    if (pty && (!pty.connected || !worktreeIdsEqual(pty.worktreeId, leaf.worktreeId))) {
      continue
    }
    const session =
      pty?.incarnationId && !pty.worktreeInferredFromCwd
        ? ports.ownedSessionOf(leaf.worktreeId)
        : null
    const savedWorkspaceId = session
      ? resolveTerminalSessionWorktreeId(session, leaf.worktreeId)
      : null
    const layout = session?.terminalLayoutsByTabId[leaf.tabId]
    const savedTabs =
      savedWorkspaceId === null ? undefined : session?.tabsByWorktree[savedWorkspaceId]
    const tabIndex = savedTabs?.findIndex((tab) => tab.id === leaf.tabId) ?? -1
    const durable =
      pty?.incarnationId &&
      savedTabs &&
      tabIndex >= 0 &&
      tabIndex === savedTabs.findLastIndex((tab) => tab.id === leaf.tabId) &&
      worktreeIdsEqual(savedTabs[tabIndex].worktreeId, leaf.worktreeId) &&
      layout?.ptyIdsByLeafId?.[leaf.leafId] === ptyId &&
      countMatchingLeaves(layout.root, leaf.leafId) === 1 &&
      session?.terminalPtyIncarnationsByPaneKey?.[paneKey] === pty.incarnationId
    panes.push({
      terminalHandle: ports.handleOf(leaf),
      paneKey,
      ...(pty?.incarnationId
        ? {
            owner: {
              key: `v1:${JSON.stringify([leaf.worktreeId, paneKey, ptyId, pty.incarnationId, agent])}`,
              persisted: Boolean(durable)
            }
          }
        : {}),
      tabId: leaf.tabId,
      leafId: leaf.leafId,
      ptyId,
      agent,
      status: titleStatus ?? reported?.status ?? null,
      liveness: titleStatus === null ? 'host' : 'title',
      name: ports.nameOf(leaf),
      workspaceId: leaf.worktreeId
    })
  }
  return panes
}

function countMatchingLeaves(node: TerminalPaneLayoutNode | null, leafId: string): number {
  if (!node) {
    return 0
  }
  return node.type === 'leaf'
    ? Number(node.leafId === leafId)
    : countMatchingLeaves(node.first, leafId) + countMatchingLeaves(node.second, leafId)
}

/** A hook-reported state as the title-status vocabulary the delivery gate speaks. */
export function agentStatusOfReportedState(state: AgentStatusState): AgentStatus {
  switch (state) {
    case 'done':
      return 'idle'
    case 'working':
      return 'working'
    case 'blocked':
    case 'waiting':
      return 'permission'
  }
}

type ProcessProbe<A extends string> = {
  startedAt: number
  inFlight: boolean
  confirmed: { incarnation: string | null; agent: A } | null
}

/**
 * Host process probes for panes the host cannot otherwise name, throttled per PTY: one in flight
 * and a fresh one only after `intervalMs`, so listing agents never runs a process scan per call.
 * A probe's answer stands for that PTY incarnation until a later probe says otherwise, because the
 * cached foreground read behind each title change cannot recognize every agent binary.
 */
export class AgentMentionProcessProbes<A extends string> {
  private readonly probes = new Map<string, ProcessProbe<A>>()

  constructor(
    private readonly intervalMs: number,
    private readonly now: () => number = Date.now
  ) {}

  confirmedAgent(ptyId: string, incarnation: string | null): A | null {
    const confirmed = this.probes.get(ptyId)?.confirmed
    return confirmed && confirmed.incarnation === incarnation ? confirmed.agent : null
  }

  /** Runs `probe` unless one is running or ran recently; it resolves to the agent it confirmed. */
  request(ptyId: string, incarnation: string | null, probe: () => Promise<A | null>): void {
    const previous = this.probes.get(ptyId)
    if (previous && (previous.inFlight || this.now() - previous.startedAt < this.intervalMs)) {
      return
    }
    const entry: ProcessProbe<A> = {
      startedAt: this.now(),
      inFlight: true,
      confirmed: previous?.confirmed ?? null
    }
    this.probes.delete(ptyId)
    this.probes.set(ptyId, entry)
    this.forgetOldest()
    void probe()
      .then(
        (agent) => {
          entry.confirmed = agent ? { incarnation, agent } : null
        },
        () => undefined
      )
      .finally(() => {
        entry.inFlight = false
      })
  }

  private forgetOldest(): void {
    if (this.probes.size <= PROBE_MEMORY) {
      return
    }
    const oldest = this.probes.keys().next().value
    if (oldest !== undefined) {
      this.probes.delete(oldest)
    }
  }
}

const PROBE_MEMORY = 256
