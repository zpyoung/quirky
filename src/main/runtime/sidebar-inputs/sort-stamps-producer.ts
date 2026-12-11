import { parseExecutionHostId, type ExecutionHostId } from '../../../shared/execution-host'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status-types'
import type { RuntimeClientEvent } from '../../../shared/runtime-client-events'
import {
  isMainAgentWorking,
  type AgentPhase,
  type AgentTransition
} from '../../../shared/agent-transitions'
import {
  classifySortStampEvent,
  enterAgentPaneState,
  isUnreadNews,
  REST_PANE,
  type AgentPaneState,
  type SortStampEvent
} from '../../../shared/sidebar-list/sort-stamps'
import type { TerminalSideEffectBatch } from '../../../shared/terminal-side-effect-facts'
import {
  agentPaneWorkspace,
  sameAgentPaneWorkspace,
  type AgentPaneChange,
  type AgentPaneWorkspace,
  type AgentTransitionDetector
} from '../../agent-hooks/agent-transition-detector'
import { noteAgentFinished, reconcileAgentFinished } from '../../needs-you/sources/agent-finished'
import {
  listTieredWorkspaces,
  readSortStamps,
  readWorkspaceRecord,
  writeSortStamps,
  writeUnreadFlag,
  type SortStampsStore
} from './sort-stamp-records'

export type { SortStampsStore } from './sort-stamp-records'

/** What the startup reconcile asks of the host, once its hook rows and PTYs have settled. */
export type StoredTierEvidence = {
  /** This machine's own workspace; unknown provenance is not local authority. */
  isLocalWorkspace: (worktreeId: string) => boolean
  /** Every PTY the workspace held: bound now, or persisted in its saved layout. */
  terminalPtyIds: (worktreeId: string) => readonly string[]
  /** True live, false absent, null when it cannot prove either. */
  probePtyLiveness: (ptyId: string) => Promise<boolean | null>
}

export type SortStampsSources = {
  store: () => SortStampsStore | null
  /** A WSL move freezes the project; stamps are background bookkeeping it drops. */
  isWriteFenced: (worktreeId: string) => boolean
  /** Consumes terminal side effects, so the host scans its own bytes for bells. */
  onClientEvent: (
    listener: (event: RuntimeClientEvent) => void,
    options: { consumesTerminalSideEffects: true }
  ) => () => void
  /** Whether a client is looking at the workspace, or at the pane's tab. */
  isViewing: (worktreeId: string, paneKey: string | null) => boolean
  /** A record's stamps or unread flag changed; clients re-list it. */
  onStampsWritten: (worktreeId: string) => void
  now: () => number
}

type TrackedPane = AgentPaneWorkspace & { state: AgentPaneState }

type UnreadPaneOwner =
  | { ptyId: string }
  | Pick<
      AgentStatusIpcPayload,
      | 'agentType'
      | 'terminalHandle'
      | 'launchToken'
      | 'runId'
      | 'executionId'
      | 'observation'
      | 'stateStartedAt'
    >

function sameNewerOwner(prior: UnreadPaneOwner, current: UnreadPaneOwner): boolean {
  if ('ptyId' in prior || 'ptyId' in current) {
    return 'ptyId' in prior && 'ptyId' in current && prior.ptyId === current.ptyId
  }
  const before = prior.observation
  const after = current.observation
  return (
    prior.agentType === current.agentType &&
    prior.terminalHandle === current.terminalHandle &&
    prior.launchToken === current.launchToken &&
    prior.runId === current.runId &&
    prior.executionId === current.executionId &&
    current.stateStartedAt >= prior.stateStartedAt &&
    (!before ||
      (after?.authorityId === before.authorityId &&
        after.incarnation === before.incarnation &&
        after.revision > before.revision))
  )
}

function unreadPaneOwner(
  row: AgentStatusIpcPayload | null,
  ptyId: string | undefined
): UnreadPaneOwner | null {
  if (!row) {
    return ptyId === undefined ? null : { ptyId }
  }
  const {
    agentType,
    terminalHandle,
    launchToken,
    runId,
    executionId,
    observation,
    stateStartedAt
  } = row
  return { agentType, terminalHandle, launchToken, runId, executionId, observation, stateStartedAt }
}

type UnreadAgentNews = {
  workspace: AgentPaneWorkspace
  panes: Map<string, UnreadPaneOwner | null>
  hasBell: boolean
}

function workspaceKey(workspace: AgentPaneWorkspace): string {
  return `${workspace.sshHostId ?? ''}|${workspace.worktreeId}`
}

function isTurnEnd(event: SortStampEvent): boolean {
  return (
    event.kind === 'agent' &&
    (event.transition === 'turn-finished' || event.transition === 'errored')
  )
}
/** A tier reconciled without a pane moving. */
const SETTLED = { from: 'rest', to: 'rest', transition: null } as const

/**
 * Writes the sort stamps of every workspace this host owns, at the source: the transition
 * detector's agent panes (terminal agents, structured chats, hookless agents' titles), bells, and
 * terminals a CLI starts. Creation stamps itself where the record is made. Rest panes are not
 * kept. The detector's news raises the workspace's unread flag unless a client is looking at it;
 * explicit reads and the lead starting another turn can clear it.
 */
export class SortStampsProducer {
  private readonly panes = new Map<string, TrackedPane>()
  private readonly unreadAgentNews = new Map<string, UnreadAgentNews>()

  constructor(private readonly sources: SortStampsSources) {
    sources.onClientEvent(
      (event) => {
        if (event.type === 'terminalSideEffects') {
          this.noteTerminalSideEffects(event.batch)
        }
      },
      { consumesTerminalSideEffects: true }
    )
  }

  /** Follows the detector's panes; subscribe before the detector attaches to its store. */
  attachAgentTransitions(transitions: AgentTransitionDetector): () => void {
    return transitions.subscribe((change) => {
      this.applyPaneChange(change, transitions)
    })
  }

  /** A terminal started by something other than a person opening it. */
  noteTerminalStarted(worktreeId: string, hostId: ExecutionHostId | undefined): void {
    const sshHostId = parseExecutionHostId(hostId)?.kind === 'ssh' ? (hostId ?? null) : null
    this.stamp({ worktreeId, sshHostId }, { kind: 'terminal-started' })
  }

  /** A record write may have moved an unread flag; a Done beside a Working pane re-tiers on it. */
  noteRecordsWritten(): void {
    this.reconcileAgentFinishedItems()
    const store = this.sources.store()
    for (const [key, { workspace }] of this.unreadAgentNews) {
      const record = readWorkspaceRecord(store, workspace)
      if (!record?.isUnread || record.unreadSource !== 'agent') {
        this.unreadAgentNews.delete(key)
      }
    }
    const phasesByWorkspace = new Map<string, { workspace: TrackedPane; phases: Set<AgentPhase> }>()
    for (const pane of this.panes.values()) {
      const key = workspaceKey(pane)
      const entry = phasesByWorkspace.get(key) ?? { workspace: pane, phases: new Set() }
      entry.phases.add(pane.state.phase)
      phasesByWorkspace.set(key, entry)
    }
    for (const { workspace, phases } of phasesByWorkspace.values()) {
      if (phases.has('done') && phases.has('working')) {
        this.writeAgentChange(workspace, SETTLED, this.sources.now())
      }
    }
  }

  /** An Agent finished item lasts as long as the unread flag an agent raised; any write may have cleared it. */
  private reconcileAgentFinishedItems(): void {
    reconcileAgentFinished((workspaceKey) => {
      const record = readWorkspaceRecord(this.sources.store(), {
        worktreeId: workspaceKey,
        sshHostId: null
      })
      if (!record) {
        return 'gone'
      }
      return record.isUnread ? 'unread' : 'read'
    })
  }

  /**
   * Clears a tier this machine stored that nothing backs after a restart: no hook row, and every
   * terminal it held proven gone by its provider. Runs once hook rows and PTYs have settled. Another
   * host's tiers stay: a host not reached yet is not one whose agents died.
   */
  async reconcileStoredTiers(evidence: StoredTierEvidence): Promise<void> {
    const probes = new Map<string, Promise<boolean>>()
    const isProvenAbsent = (ptyId: string): Promise<boolean> => {
      let probe = probes.get(ptyId)
      if (!probe) {
        // A probe that throws is unverifiable, never evidence the terminal died.
        probe = evidence.probePtyLiveness(ptyId).then(
          (live) => live === false,
          () => false
        )
        probes.set(ptyId, probe)
      }
      return probe
    }
    const candidates = listTieredWorkspaces(this.sources.store()).filter(
      (worktreeId) => evidence.isLocalWorkspace(worktreeId) && !this.isBacked(worktreeId)
    )
    await Promise.all(
      candidates.map(async (worktreeId) => {
        const ptyIds = evidence.terminalPtyIds(worktreeId)
        const absent = await Promise.all(ptyIds.map(isProvenAbsent))
        // No terminal on record proves nothing (a chat republishes later, a client owns the
        // layout); a pane can also report while the probes are in flight.
        if (ptyIds.length > 0 && absent.every(Boolean) && !this.isBacked(worktreeId)) {
          this.writeAgentChange({ worktreeId, sshHostId: null }, SETTLED, this.sources.now())
        }
      })
    )
  }

  private isBacked(worktreeId: string): boolean {
    for (const pane of this.panes.values()) {
      if (!pane.sshHostId && pane.worktreeId === worktreeId) {
        return true
      }
    }
    return false
  }

  private applyPaneChange(change: AgentPaneChange, detector: AgentTransitionDetector): void {
    const { paneKey, workspace, at } = change
    const row = detector.latestRow(paneKey)
    if (
      change.kind === 'observed' &&
      workspace &&
      row &&
      isMainAgentWorking(row) &&
      this.clearUnreadPane(workspace, paneKey, row)
    ) {
      this.writeAgentChange(workspace, SETTLED, at, null, true)
    }
    if (change.kind === 'seeded') {
      // An agent idle at its first title has finished no turn, unless the record says it had.
      const phase =
        change.fromTitle &&
        change.phase === 'done' &&
        readSortStamps(this.sources.store(), change.workspace)?.smartTier !== 'done'
          ? 'rest'
          : change.phase
      this.seed(change.paneKey, change.workspace, phase, change.at)
    } else if (change.kind === 'moved') {
      this.applyMove(change, row)
    }
  }

  private noteTerminalSideEffects(batch: TerminalSideEffectBatch): void {
    const { worktreeId, paneKey } = batch
    if (!worktreeId) {
      return
    }
    const workspace = agentPaneWorkspace(worktreeId, batch.connectionId)
    for (const fact of batch.facts) {
      if (fact.kind === 'bell') {
        this.stamp(workspace, { kind: 'bell' }, this.sources.now(), paneKey ?? null)
      }
    }
  }

  /**
   * Takes the observed phase as it is and reconciles the tier, without a Recent stamp. A phase the
   * record already holds keeps its time, so a restart rewrites nothing.
   */
  private seed(
    paneKey: string,
    workspace: AgentPaneWorkspace,
    phase: AgentPhase,
    observedAt: number
  ): void {
    const stored = readSortStamps(this.sources.store(), workspace)
    const state = {
      phase,
      at: stored?.smartTier === phase && stored.smartAt !== undefined ? stored.smartAt : observedAt
    }
    // A pane seeded at rest adds no tier; clearing one nothing backs is the reconcile's call.
    if (state.phase === 'rest') {
      if (this.panes.delete(paneKey)) {
        this.writeAgentChange(workspace, SETTLED, this.sources.now())
      }
      return
    }
    this.panes.set(paneKey, { ...workspace, state })
    this.writeAgentChange(
      workspace,
      { from: state.phase, to: state.phase, transition: null },
      this.sources.now()
    )
  }

  /** The detector moved one pane; the tier takes its phase as given. */
  private applyMove(
    change: Extract<AgentPaneChange, { kind: 'moved' }>,
    row: AgentStatusIpcPayload | null
  ): void {
    const { paneKey, workspace, from, to, at, transition } = change
    const state = enterAgentPaneState(this.panes.get(paneKey)?.state ?? REST_PANE, to, at)
    if (state.phase === 'rest') {
      this.panes.delete(paneKey)
    } else {
      this.panes.set(paneKey, { ...workspace, state })
    }
    const owner = unreadPaneOwner(row, change.ptyId)
    const cleared =
      !row && owner !== null && to === 'working' && this.clearUnreadPane(workspace, paneKey, owner)
    this.writeAgentChange(workspace, { from, to, transition }, at, paneKey, cleared, owner)
  }

  private writeAgentChange(
    workspace: AgentPaneWorkspace,
    change: { from: AgentPhase; to: AgentPhase; transition: AgentTransition | null },
    now: number,
    paneKey: string | null = null,
    unreadChanged = false,
    owner: UnreadPaneOwner | null = null
  ): void {
    const panes: AgentPaneState[] = []
    for (const pane of this.panes.values()) {
      if (sameAgentPaneWorkspace(pane, workspace)) {
        panes.push(pane.state)
      }
    }
    this.stamp(workspace, { kind: 'agent', ...change, panes }, now, paneKey, unreadChanged, owner)
  }

  private clearUnreadPane(
    workspace: AgentPaneWorkspace,
    paneKey: string,
    owner: UnreadPaneOwner
  ): boolean {
    if (!workspace.sshHostId && this.sources.isWriteFenced(workspace.worktreeId)) {
      return false
    }
    const key = workspaceKey(workspace)
    const news = this.unreadAgentNews.get(key)
    const prior = news?.panes.get(paneKey)
    if (!news || !prior || !sameNewerOwner(prior, owner)) {
      return false
    }
    // The stored source is monotonic while unread; keep the independent bell until an explicit read.
    news.panes.delete(paneKey)
    if (news.panes.size !== 0 || news.hasBell) {
      return false
    }
    this.unreadAgentNews.delete(key)
    const store = this.sources.store()
    const record = readWorkspaceRecord(store, workspace)
    if (!record?.isUnread || record.unreadSource !== 'agent') {
      return false
    }
    return writeUnreadFlag(store, workspace, false)
  }

  // One clock read per event, so a pane's time and its Recent stamp agree.
  private stamp(
    workspace: AgentPaneWorkspace,
    event: SortStampEvent,
    now = this.sources.now(),
    paneKey: string | null = null,
    unreadChanged = false,
    owner: UnreadPaneOwner | null = null
  ): void {
    // A WSL move only takes this machine's projects.
    if (!workspace.sshHostId && this.sources.isWriteFenced(workspace.worktreeId)) {
      return
    }
    // Filters never gate this shared dot (clients' Filters differ); banners, sounds and pushes mute per surface.
    const turnEnd = isTurnEnd(event)
    const unreadNews = isUnreadNews(event)
    const unwatched =
      (unreadNews || turnEnd) && !this.sources.isViewing(workspace.worktreeId, paneKey)
    const store = this.sources.store()
    const key = workspaceKey(workspace)
    const before = unreadNews && unwatched ? readWorkspaceRecord(store, workspace) : undefined
    const raised =
      unreadNews &&
      unwatched &&
      writeUnreadFlag(store, workspace, true, event.kind === 'bell' ? 'bell' : 'agent')
    if (unreadNews && unwatched) {
      const news = before?.isUnread ? this.unreadAgentNews.get(key) : undefined
      if (event.kind === 'bell') {
        if (news) {
          news.hasBell = true
        }
      } else if (paneKey !== null && owner !== null) {
        if (news) {
          const previous = news.panes.get(paneKey)
          // A reused pane can have unread news from both owners; neither may consume the other.
          news.panes.set(
            paneKey,
            previous === undefined || (previous && sameNewerOwner(previous, owner)) ? owner : null
          )
        } else if (raised) {
          this.unreadAgentNews.set(key, {
            workspace,
            panes: new Map([[paneKey, owner]]),
            hasBell: before?.isUnread === true && before.unreadSource === 'bell'
          })
        }
      }
    }
    const isUnread = readWorkspaceRecord(store, workspace)?.isUnread === true
    // a flag an earlier request for input already raised still means this finish went unseen
    if (turnEnd && unwatched && (raised || isUnread)) {
      noteAgentFinished(workspace.worktreeId, now)
    }
    const current = readSortStamps(this.sources.store(), workspace)
    const next = current && classifySortStampEvent(current, event, now, isUnread)
    if (next) {
      writeSortStamps(this.sources.store(), workspace, next)
    }
    if (next || raised || unreadChanged) {
      this.sources.onStampsWritten(workspace.worktreeId)
    }
  }
}
