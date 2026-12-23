import { agentJournalSubmissionKey } from '../../../../shared/agent-session-journal-item-key'
import type { AgentJournalTurnLifecycle } from '../../../../shared/agent-session-journal-types'
import type { AgentSessionWorkspaceKind } from '../../../../shared/agent-session-record'
import type {
  TurnChangesViewOnlyReason,
  TurnChangesWriter
} from '../../../../shared/turn-changes-review'
import { snapshotWorkspaceTree, type WorkspaceTreeSnapshot } from '../../../git/turn-tree-snapshot'
import type { StructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger'
import { isTurnReviewChat } from './turn-review-chat'
import { TurnStartSnapshots, type TurnStartSnapshot } from './turn-start-snapshots'
import type { RetainedTurnTrees, TurnToRetain, TurnTreeRetention } from './turn-tree-retention'
import { distinctTurnWriters, TurnWriterWatch } from './turn-writer-watch'

/** Names of the files an editor saved in the workspace between two host-clock instants. */
export type EditorSavesDuring = (
  workspaceId: string,
  from: number,
  to: number
) => readonly string[] | Promise<readonly string[]>

export type TurnReviewRecorderDeps = {
  provider: (sessionId: string) => string | undefined
  /** Where the chat's agent runs on this host; null when this host has no directory for it. */
  workspace: (
    sessionId: string
  ) => Promise<{ directory: string; kind: AgentSessionWorkspaceKind } | null>
  workspaceId: (sessionId: string) => string | undefined
  listActiveWriters: (cwd: string, excludingSessionId: string) => Promise<TurnChangesWriter[]>
  editorSavesDuring?: EditorSavesDuring
  retention: TurnTreeRetention
  logger: StructuredAgentSessionLogger
  now?: () => number
  snapshot?: typeof snapshotWorkspaceTree
}

/** What a reviewed turn's end established. */
export type ReviewedTurnEnd = {
  /** The tree taken before this turn's own send reached the agent; null when there is none it may
   *  be reverted to. */
  start: Extract<WorkspaceTreeSnapshot, { tree: string }> | null
  /** Why not, when `start` is null. */
  viewOnly?: TurnChangesViewOnlyReason
  otherWriters: TurnChangesWriter[]
}

/** One running turn of a chat whose turns can be reviewed. */
export type ReviewedTurn = {
  /** The workspace as this turn's card compares it: a folder inside a repository counts. */
  snapshot: (directory: string) => Promise<WorkspaceTreeSnapshot>
  /** Call in the commit that ends the turn: what it settles is read before the first await. */
  end: (turn: AgentJournalTurnLifecycle, turnItemId: string) => Promise<ReviewedTurnEnd>
  abandon: () => void
}

/**
 * The host's record of a reviewable turn: the tree taken before its send, who else was working
 * while it ran, and the trees kept afterwards. Does nothing for any other chat.
 */
export class TurnReviewRecorder {
  private readonly starts: TurnStartSnapshots
  private readonly watches = new Map<TurnWriterWatch, string>()

  constructor(private readonly deps: TurnReviewRecorderDeps) {
    this.starts = new TurnStartSnapshots(() => this.now())
  }

  /**
   * Null, at once, for a chat that is not reviewed. Otherwise resolves before the send may be
   * dispatched, with a call that drops the tree should the send never reach the agent.
   */
  captureStart(
    sessionId: string,
    clientMessageId: string,
    signal: AbortSignal | undefined
  ): Promise<() => void> | null {
    if (!this.reviews(sessionId)) {
      return null
    }
    const userItemId = agentJournalSubmissionKey(clientMessageId)
    return this.starts
      .capture(
        sessionId,
        userItemId,
        {
          take: async () => {
            const workspace = await this.deps.workspace(sessionId)
            return workspace ? this.snapshot(workspace.directory) : null
          },
          writersAtSend: this.activeWriters(sessionId).catch(() => [])
        },
        signal
      )
      .then((taken) => {
        if (taken.outcome !== 'ready' && !signal?.aborted) {
          this.deps.logger.warn('dispatching a send without its turn snapshot', {
            scope: 'turn-snapshots',
            sessionId,
            outcome: taken.outcome,
            ...(taken.failure ? { reason: taken.failure } : {})
          })
        }
        return () => this.starts.discard(sessionId, userItemId)
      })
  }

  /** Null for a chat that is not reviewed. */
  turnOpened(sessionId: string): ReviewedTurn | null {
    if (!this.reviews(sessionId)) {
      return null
    }
    const openedAt = this.now()
    const watch = new TurnWriterWatch(() => this.activeWriters(sessionId))
    this.watches.set(watch, sessionId)
    return {
      snapshot: (directory) => this.snapshot(directory),
      end: (turn, turnItemId) => {
        this.watches.delete(watch)
        return this.end(sessionId, turn, turnItemId, watch, openedAt)
      },
      abandon: () => {
        this.watches.delete(watch)
        watch.abandon()
      }
    }
  }

  retain(sessionId: string, turn: TurnToRetain): Promise<boolean> {
    return this.deps.retention.retain(sessionId, turn)
  }

  readRetainedTurnTrees(sessionId: string, turnId: string): Promise<RetainedTurnTrees> {
    return this.deps.retention.readRetainedTurnTrees(sessionId, turnId)
  }

  settleExpiredCards(sessionId: string): Promise<void> {
    return this.deps.retention.settleExpiredCards(sessionId)
  }

  deleteSession(sessionId: string): Promise<void> {
    this.starts.forget(sessionId)
    for (const [watch, owner] of this.watches) {
      if (owner === sessionId) {
        this.watches.delete(watch)
        watch.abandon()
      }
    }
    return this.deps.retention.deleteSession(sessionId)
  }

  drainPendingDeletes(): Promise<void> {
    return this.deps.retention.drainPendingDeletes()
  }

  private async end(
    sessionId: string,
    turn: AgentJournalTurnLifecycle,
    turnItemId: string,
    watch: TurnWriterWatch,
    openedAt: number
  ): Promise<ReviewedTurnEnd> {
    // A turn no send ever named keeps naming itself.
    const sentBy =
      turn.startedBy !== 'agent' && turn.userItemId !== turnItemId ? turn.userItemId : undefined
    const taken = sentBy === undefined ? null : this.starts.claim(sessionId, sentBy)
    this.starts.turnEnded(sessionId)
    const endedAt = this.now()
    const watched = watch.stop()
    const otherWriters = distinctTurnWriters([
      ...((await taken?.writersAtSend) ?? []),
      ...(await watched),
      ...(await this.editorSaves(sessionId, taken?.takenAt ?? openedAt, endedAt))
    ])
    return { ...startOf(sentBy, taken), otherWriters }
  }

  private async editorSaves(
    sessionId: string,
    from: number,
    to: number
  ): Promise<TurnChangesWriter[]> {
    const workspaceId = this.deps.workspaceId(sessionId)
    if (workspaceId === undefined) {
      return []
    }
    try {
      const saved = (await this.deps.editorSavesDuring?.(workspaceId, from, to)) ?? []
      return saved.map((name) => ({ kind: 'editor-save', name }))
    } catch (error) {
      this.deps.logger.warn('reading editor saves for a turn failed', {
        scope: 'turn-snapshots',
        sessionId,
        error
      })
      return []
    }
  }

  private async activeWriters(sessionId: string): Promise<TurnChangesWriter[]> {
    const workspace = await this.deps.workspace(sessionId)
    return workspace ? this.deps.listActiveWriters(workspace.directory, sessionId) : []
  }

  private snapshot(directory: string): Promise<WorkspaceTreeSnapshot> {
    const options = { subfolder: true, seedIndex: true }
    return (this.deps.snapshot ?? snapshotWorkspaceTree)(directory, options)
  }

  private reviews(sessionId: string): boolean {
    return isTurnReviewChat(this.deps.provider(sessionId))
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

function startOf(
  sentBy: string | undefined,
  taken: TurnStartSnapshot | null
): Pick<ReviewedTurnEnd, 'start' | 'viewOnly'> {
  if (sentBy === undefined) {
    return { start: null, viewOnly: 'agent-started' }
  }
  if (taken?.outcome === 'failed') {
    return { start: null, viewOnly: 'snapshot-failed' }
  }
  if (!taken?.snapshot || taken.overtaken) {
    return { start: null, viewOnly: 'snapshot-late' }
  }
  return 'tree' in taken.snapshot ? { start: taken.snapshot } : { start: null, viewOnly: 'not-git' }
}
