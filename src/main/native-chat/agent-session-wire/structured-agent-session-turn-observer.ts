// What the host derives from a journal commit that no adapter writes: the Changes card's
// `turn-changes` item and the Tests card's `test-result` item.
//
// WHY THE HOST DERIVES THEM FROM THE JOURNAL: Claude and Codex write their own turn and tool rows
// and only ACP and pi go through the provider timeline assembler, so the one place every agent's
// turn start, turn end and finished tool call shows up alike is the journal commit. It also runs
// on the host that runs the agent, so a remote workspace needs nothing more.
//
// WHY ASYNC: a snapshot walks the work tree. Nothing here sits on a write's path: a commit is
// scanned synchronously for what is new, and the git work and the follow-up write run after it.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalCursor,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity,
  type AgentJournalTurnLifecycle,
  type AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type { TurnChangesFile } from '../../../shared/agent-session-journal-v1-items'
import type { AgentSessionWorkspaceKind } from '../../../shared/agent-session-record'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  listTreeChanges,
  snapshotWorkspaceTree,
  type WorkspaceTreeSnapshot
} from '../../git/turn-tree-snapshot'
import type { JournalItemLinkageVisitor } from '../agent-session-journal/journal-store-contracts'
import { TurnToolResults } from './turn-tool-results'
import { ChatReviewCards } from '../agent-session-timeline/chat-review-cards'
import {
  editToolTurnChanges,
  gitTreeTurnChanges,
  turnChangesIdentity
} from '../agent-session-timeline/turn-changes-item'
import { editedPathsOfItem, editToolFiles } from '../agent-session-timeline/turn-edit-tool-paths'
import {
  attributeTurnChanges,
  turnWriteEvidence
} from '../agent-session-timeline/turn-changes-attribution'
import type {
  ReviewedTurn,
  TurnReviewRecorder
} from '../turn-review/snapshots/turn-review-recorder'
import {
  comparedFrom,
  retainedTurnReview,
  turnChangesReviewOf,
  type TurnBefore
} from '../turn-review/snapshots/reviewed-turn-card'
import { hostTurnWorkspace } from '../turn-review/snapshots/host-turn-workspace'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'
import type { StructuredAgentSessionLogger } from './structured-agent-session-logger'
import { structuredAgentSessionConversationFence } from './structured-agent-session-provider-child'
import {
  createTurnObserverNotifier,
  extractEditedOutside,
  getHostTurnObserverListener,
  resolveTurnWorkspaceRoots,
  type TurnObserverListener,
  type TurnObserverNotifier
} from './turn-observer-listener'
/** The part of a journal the observer reads and writes. */
export type TurnObserverJournal = {
  cursor(): AgentJournalCursor
  itemBody(itemId: string): AgentJournalItemBody | null
  visitItemsWithLinkage(visit: JournalItemLinkageVisitor): void
  appendItem(
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    options: { fence: number; turnScope: AgentJournalTurnScope }
  ): Promise<unknown>
}

export type TurnObserverWorkspace = {
  directory: string
  kind: AgentSessionWorkspaceKind
}

export type { TurnObserverListener, TurnObserverUnattributedReason } from './turn-observer-listener'
export { registerHostTurnObserverListener } from './turn-observer-listener'

export type StructuredAgentSessionTurnObserverDeps = {
  /** Where the session's agent runs; null when this host has no directory for it. */
  workspace: (sessionId: string) => Promise<TurnObserverWorkspace | null>
  /** The fence a host-written row is stamped with. */
  fence: (sessionId: string) => number
  logger: StructuredAgentSessionLogger
  /** False when this process may not write the journal. */
  canWrite?: () => boolean
  snapshot?: typeof snapshotWorkspaceTree
  changes?: typeof listTreeChanges
  turnListener?: TurnObserverListener
  reviewCards?: Pick<ChatReviewCards, 'record'>
  review?: Pick<TurnReviewRecorder, 'turnOpened' | 'retain'>
}

type WatchedTurn = { turnId: string; before: Promise<TurnBefore>; reviewed?: ReviewedTurn }

// weak so an idle-released journal is not kept alive by the observer
type SessionState = {
  journalRef: WeakRef<TurnObserverJournal>
  epoch: string
  sequence: number
  turns: Map<string, WatchedTurn>
  unstartedTurns: Map<string, string>
  tools: TurnToolResults
}
const MAX_OBSERVED_SESSIONS = 64

export class StructuredAgentSessionTurnObserver {
  private readonly states = new Map<string, SessionState>()
  private readonly pending = new Set<Promise<void>>()
  private readonly notifier: TurnObserverNotifier

  constructor(private readonly deps: StructuredAgentSessionTurnObserverDeps) {
    this.notifier = createTurnObserverNotifier(
      () => this.deps.turnListener,
      () => this.deps.logger
    )
  }

  /** Resolves once every snapshot and write started so far has finished. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all(this.pending)
    }
  }

  /**
   * One journal commit. The first one a journal shows only records where it is, so history, a
   * restore and a rewind produce nothing; a turn that ends with no recorded start writes no
   * `turn-changes`.
   */
  observe(sessionId: string, journal: TurnObserverJournal): void {
    try {
      this.scan(sessionId, journal)
    } catch (error) {
      // Derived rows are extras: a commit's own delivery must never fail for them.
      this.deps.logger.warn('scanning a journal commit for turn items failed', {
        scope: 'turn-changes',
        sessionId,
        error
      })
    }
  }

  private scan(sessionId: string, journal: TurnObserverJournal): void {
    const cursor = journal.cursor()
    const state = this.states.get(sessionId)
    if (
      !state ||
      state.journalRef.deref() !== journal ||
      state.epoch !== cursor.epoch ||
      cursor.sequence < state.sequence
    ) {
      const unstartedTurns = new Map<string, string>()
      if (this.deps.turnListener) {
        journal.visitItemsWithLinkage((itemId, _sequence, body, attribution) => {
          if (!isRootAgentJournalItem(attribution)) {
            return
          }
          const turn = readAgentJournalTurn(body)
          if (turn?.state === 'running') {
            unstartedTurns.set(itemId, turn.turnId)
          }
        })
      }
      state?.turns.forEach((watched) => watched.reviewed?.abandon())
      const journalRef = new WeakRef(journal)
      const next: SessionState = {
        journalRef,
        epoch: cursor.epoch,
        sequence: cursor.sequence,
        turns: new Map(),
        unstartedTurns,
        tools: new TurnToolResults({
          sessionId,
          reviewCards: this.deps.reviewCards,
          read: (itemId) => journalRef.deref()?.itemBody(itemId) ?? null,
          current: () =>
            this.deps.canWrite?.() !== false && journalRef.deref()?.cursor().epoch === next.epoch,
          workspace: () => this.deps.workspace(sessionId),
          publish: (identity, body, scope) => this.append(sessionId, next, identity, body, scope),
          track: (work) => this.track(work)
        })
      }
      this.remember(sessionId, next)
      return
    }
    this.settleWatched(sessionId, state, journal)
    if (cursor.sequence > state.sequence) {
      const floor = state.sequence
      state.sequence = cursor.sequence
      journal.visitItemsWithLinkage((itemId, sequence, body, attribution) => {
        if (sequence > floor && isRootAgentJournalItem(attribution)) {
          this.observeNewItem(sessionId, state, itemId, body, attribution.turnScope)
        }
      })
    }
  }

  private remember(sessionId: string, state: SessionState): void {
    this.states.delete(sessionId)
    this.states.set(sessionId, state)
    for (const oldest of [...this.states.keys()].slice(
      0,
      Math.max(0, this.states.size - MAX_OBSERVED_SESSIONS)
    )) {
      const evicted = this.states.get(oldest)
      this.states.delete(oldest)
      if (evicted) {
        evicted.turns.forEach((watched) => watched.reviewed?.abandon())
        this.notifier.evicted(
          this.deps.workspace,
          oldest,
          evicted.turns.values(),
          evicted.unstartedTurns.values(),
          (work) => this.track(work)
        )
      }
    }
  }

  private settleWatched(
    sessionId: string,
    state: SessionState,
    journal: TurnObserverJournal
  ): void {
    for (const [turnItemId, watched] of state.turns) {
      const turn = readAgentJournalTurn(journal.itemBody(turnItemId) ?? undefined)
      if (turn?.state === 'running') {
        continue
      }
      state.turns.delete(turnItemId)
      if (turn) {
        this.track(this.finishTurn(sessionId, state, turnItemId, turn, watched))
      } else {
        watched.reviewed?.abandon()
      }
    }
    for (const [turnItemId, turnId] of state.unstartedTurns) {
      const turn = readAgentJournalTurn(journal.itemBody(turnItemId) ?? undefined)
      if (turn?.state === 'running') {
        continue
      }
      state.unstartedTurns.delete(turnItemId)
      if (turn && this.deps.turnListener) {
        this.track(
          this.notifier.unattributedResolved(
            this.deps.workspace,
            sessionId,
            turn.turnId || turnId,
            'no-start-snapshot'
          )
        )
      }
    }
    state.tools.settle()
  }

  private observeNewItem(
    sessionId: string,
    state: SessionState,
    itemId: string,
    body: AgentJournalItemBody,
    turnScope: AgentJournalTurnScope | undefined
  ): void {
    const turn = readAgentJournalTurn(body)
    if (turn) {
      if (turn.state === 'running') {
        const reviewed = this.deps.review?.turnOpened(sessionId) ?? undefined
        const before = this.snapshotBefore(sessionId, turn.turnId, reviewed)
        this.track(before)
        state.turns.set(itemId, { turnId: turn.turnId, before, reviewed })
      } else if (this.deps.turnListener) {
        this.track(
          this.notifier.unattributedResolved(
            this.deps.workspace,
            sessionId,
            turn.turnId,
            'no-start-snapshot'
          )
        )
      }
      return
    }
    if (body.kind === 'tool-call') {
      state.tools.observe(itemId, body, turnScope ?? AGENT_JOURNAL_THREAD_SCOPE)
    }
  }

  private snapshotBefore(
    sessionId: string,
    turnId: string,
    reviewed: ReviewedTurn | undefined
  ): Promise<TurnBefore> {
    let resolvedDirectory: string | undefined
    return this.resolveBefore(sessionId, turnId, reviewed, (dir) => {
      resolvedDirectory = dir
    }).catch((error: unknown) => ({
      kind: 'failed' as const,
      ...(resolvedDirectory !== undefined ? { directory: resolvedDirectory } : {}),
      reason: error instanceof Error ? error.message : String(error)
    }))
  }

  private async resolveBefore(
    sessionId: string,
    turnId: string,
    reviewed: ReviewedTurn | undefined,
    onDirectory: (directory: string) => void
  ): Promise<TurnBefore> {
    const workspace = await this.deps.workspace(sessionId)
    if (!workspace) {
      return { kind: 'none' }
    }
    onDirectory(workspace.directory)
    this.notifier.started(sessionId, turnId, workspace.directory)
    const snapshot = await (reviewed?.snapshot ?? this.deps.snapshot ?? snapshotWorkspaceTree)(
      workspace.directory
    )
    if ('tree' in snapshot) {
      return { kind: 'tree', directory: workspace.directory, ...snapshot }
    }
    if ('failed' in snapshot) {
      return { kind: 'failed', directory: workspace.directory, reason: snapshot.failed }
    }
    // a plain folder added as a project is recorded as a worktree, and a reviewed turn still needs its card
    return workspace.kind === 'folder' || reviewed
      ? { kind: 'plain-folder', directory: workspace.directory }
      : { kind: 'none' }
  }

  private async finishTurn(
    sessionId: string,
    state: SessionState,
    turnItemId: string,
    turn: AgentJournalTurnLifecycle,
    watched: WatchedTurn
  ): Promise<void> {
    // before any await: the next send must not be dispatched ahead of what the turn's end settles
    const ending = watched.reviewed?.end(turn, turnItemId)
    const opened = await watched.before
    const ended = await ending
    const before = comparedFrom(opened, ended)
    if (before.kind === 'none') {
      return
    }
    if (before.kind === 'failed') {
      this.warnSnapshotFailed(sessionId, watched.turnId, before.reason)
      if (before.directory !== undefined) {
        this.notifier.unattributed(sessionId, watched.turnId, before.directory, 'snapshot-failed')
      }
      return
    }
    const scope: AgentJournalTurnScope = { kind: 'turn', turnItemId }
    const items = this.turnItems(state, turnItemId)
    const editedPaths = items.flatMap(editedPathsOfItem)
    const roots = await resolveTurnWorkspaceRoots(before.directory)
    const editedOutside = await extractEditedOutside(editedPaths, before.directory, roots)
    if (before.kind === 'plain-folder') {
      const files = editToolFiles(editedPaths, before.directory)
      const review = ended && turnChangesReviewOf(ended, 'not-git', items)
      const body = editToolTurnChanges(watched.turnId, files, review)
      if (body) {
        await this.append(sessionId, state, turnChangesIdentity(watched.turnId), body, scope)
      }
      if (this.deps.turnListener) {
        const evidence = turnWriteEvidence(items)
        if (evidence.writesBeyondEditTools) {
          this.notifier.unattributed(
            sessionId,
            watched.turnId,
            before.directory,
            'shell-writes-in-folder'
          )
        } else if (files.length > 0 || editedOutside.length > 0) {
          this.notifier.attributed(
            sessionId,
            watched.turnId,
            before.directory,
            files,
            editedOutside
          )
        }
      }
      return
    }
    let after: WorkspaceTreeSnapshot
    try {
      after = await (watched.reviewed?.snapshot ?? this.deps.snapshot ?? snapshotWorkspaceTree)(
        before.directory
      )
    } catch (error) {
      this.warnSnapshotFailed(
        sessionId,
        watched.turnId,
        error instanceof Error ? error.message : String(error)
      )
      this.notifier.unattributed(sessionId, watched.turnId, before.directory, 'snapshot-failed')
      return
    }
    if (!('tree' in after)) {
      if ('failed' in after) {
        this.warnSnapshotFailed(sessionId, watched.turnId, after.failed)
      }
      this.notifier.unattributed(sessionId, watched.turnId, before.directory, 'snapshot-failed')
      return
    }
    if (after.tree === before.tree) {
      if (editedOutside.length > 0) {
        this.notifier.attributed(sessionId, watched.turnId, before.directory, [], editedOutside)
      }
      return
    }
    const changes = this.deps.changes ?? listTreeChanges
    let files: TurnChangesFile[]
    try {
      files = await changes(before.directory, before.tree, after.tree)
    } catch (error) {
      this.warnSnapshotFailed(
        sessionId,
        watched.turnId,
        error instanceof Error ? error.message : String(error)
      )
      this.notifier.unattributed(sessionId, watched.turnId, before.directory, 'snapshot-failed')
      return
    }
    const evidence = turnWriteEvidence(items)
    const headChanges = new Set<string>()
    if (
      before.head !== undefined &&
      after.head !== undefined &&
      before.head !== after.head &&
      evidence.writesBeyondEditTools &&
      !evidence.mayMoveHead
    ) {
      // unreadable, the move attributes nothing away: the card errs toward listing a file
      const moved = await changes(before.directory, before.head, after.head).catch(() => [])
      for (const file of moved) {
        headChanges.add(file.path)
        if (file.oldPath !== undefined) {
          headChanges.add(file.oldPath)
        }
      }
    }
    const attributed = attributeTurnChanges(files, evidence, roots, headChanges)
    let review = ended && turnChangesReviewOf(ended, ended.viewOnly, items)
    if (review && attributed.length > 0 && this.deps.review) {
      const turnTrees = { fromTree: before.tree, toTree: after.tree }
      review = await retainedTurnReview(
        this.deps.review,
        sessionId,
        { turnId: watched.turnId, cwd: before.directory, ...turnTrees },
        review
      )
    }
    const body = gitTreeTurnChanges(watched.turnId, before.tree, after.tree, attributed, review)
    if (body) {
      await this.append(sessionId, state, turnChangesIdentity(watched.turnId), body, scope)
    }
    this.notifier.attributed(sessionId, watched.turnId, before.directory, attributed, editedOutside)
  }

  private turnItems(state: SessionState, turnItemId: string): AgentJournalItemBody[] {
    const items: AgentJournalItemBody[] = []
    state.journalRef.deref()?.visitItemsWithLinkage((_itemId, _sequence, body, attribution) => {
      if (
        attribution.turnScope?.kind === 'turn' &&
        attribution.turnScope.turnItemId === turnItemId
      ) {
        items.push(body)
      }
    })
    return items
  }

  private warnSnapshotFailed(sessionId: string, turnId: string, reason: string): void {
    this.deps.logger.warn('snapshotting the workspace for a turn failed', {
      scope: 'turn-changes',
      sessionId,
      turnId,
      reason
    })
  }

  private async append(
    sessionId: string,
    state: SessionState,
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    turnScope: AgentJournalTurnScope
  ): Promise<void> {
    // A rewind or restore replaced the rows this was derived from.
    const journal = state.journalRef.deref()
    if (!journal || this.deps.canWrite?.() === false || journal.cursor().epoch !== state.epoch) {
      return
    }
    try {
      await journal.appendItem(identity, body, {
        fence: this.deps.fence(sessionId),
        turnScope
      })
    } catch (error) {
      this.deps.logger.warn('writing a derived turn item failed', {
        scope: 'turn-changes',
        sessionId,
        item: agentJournalItemKey(identity),
        error
      })
    }
  }

  private track(work: Promise<unknown>): void {
    const settled: Promise<void> = work.then(
      () => undefined,
      (error: unknown) => {
        this.deps.logger.warn('deriving a turn item failed', { scope: 'turn-changes', error })
      }
    )
    this.pending.add(settled)
    void settled.finally(() => this.pending.delete(settled))
  }
}

/** The observer a host runs: the workspace is the directory the session's agent launches in, and
 *  rows are stamped with the conversation's current fence. */
export function createHostTurnObserver(
  deps: () => Pick<StructuredAgentSessionHostDeps, 'store' | 'resolveWorkspacePath' | 'logger'>,
  review?: StructuredAgentSessionTurnObserverDeps['review']
): StructuredAgentSessionTurnObserver {
  return new StructuredAgentSessionTurnObserver({
    ...(review ? { review } : {}),
    workspace: (sessionId) => hostTurnWorkspace(deps(), sessionId),
    fence: (sessionId) => structuredAgentSessionConversationFence(deps().store, sessionId),
    canWrite: () => !deps().store.readOnly,
    reviewCards: new ChatReviewCards(),
    get logger() {
      return deps().logger
    },
    get turnListener() {
      return getHostTurnObserverListener()
    }
  })
}
