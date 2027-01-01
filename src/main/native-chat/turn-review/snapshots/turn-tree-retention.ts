import { stat } from 'node:fs/promises'
import { runCheckpointGit } from '../../checkpoints/git-checkpoint-env'
import { resolveLocalGitCommonDir } from '../../checkpoints/git-checkpoint-repo-probe'
import type { StructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger'
import type { JournalHostDatabase } from '../../agent-session-journal/journal-host-database'
import {
  deleteTurnTreeRefs,
  hasTurnTreeRef,
  holdTurnTrees,
  turnTreeRef,
  turnTreeScopeRefPrefix
} from './turn-tree-refs'
import { TurnTreeStore, type TurnTreeRow } from './turn-tree-store'

export const RETAINED_TURNS_PER_CHAT = 50
const RETRY_DELAYS_MS: readonly number[] = [1_000, 10_000, 60_000, 600_000]

/** Why a turn's trees cannot be read: aged out past the limit, never held (or the chat deleted),
 *  or the folder or its repository is not there now. */
export type TurnTreesGoneReason = 'expired' | 'not-retained' | 'repo-missing'

export type RetainedTurnTrees =
  | {
      ok: true
      /** Whole-repository trees: a file's path in them is `prefix` plus its turn-relative path. */
      fromTree: string
      toTree: string
      /** The folder the turn ran in; a turn-relative path resolves against it on disk. */
      folder: string
      /** `folder` below the repository top level: empty, or ending in `/`. */
      prefix: string
    }
  | { ok: false; reason: TurnTreesGoneReason }

export type TurnToRetain = {
  turnId: string
  cwd: string
  fromTree: string
  toTree: string
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

/** Holds each reviewed turn's trees with hidden refs, the latest few per chat, until the chat is
 *  deleted. Nothing here throws at a caller. */
export class TurnTreeRetention {
  private readonly store: TurnTreeStore
  private readonly lanes = new Map<string, Promise<unknown>>()
  private readonly deleted = new Set<string>()
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly attempts = new Map<string, number>()

  constructor(
    private readonly deps: {
      database: () => JournalHostDatabase
      /** False only once the chat's record is gone; an unreadable record still counts. */
      chatExists: (sessionId: string) => boolean
      /** Removes the notes a purged chat was owed; throws when it could not. */
      forgetChatNotes: (sessionId: string) => void | Promise<void>
      /** Writes on the chat's cards that these turns expired; nothing while it is not open. */
      markCardsExpired: (sessionId: string, turnIds: readonly string[]) => Promise<void>
      logger: StructuredAgentSessionLogger
      limit?: number
      retryDelaysMs?: readonly number[]
    }
  ) {
    this.store = new TurnTreeStore(deps.database)
  }

  /** False when the trees are not held, so the turn cannot be promised a revert. */
  retain(sessionId: string, turn: TurnToRetain): Promise<boolean> {
    return this.serialize(sessionId, async () => {
      if (this.deleted.has(sessionId) || !this.store.writable) {
        return false
      }
      const gitCommonDir = await resolveLocalGitCommonDir(turn.cwd)
      if (!gitCommonDir) {
        return false
      }
      const { stdout } = await runCheckpointGit({ cwd: turn.cwd }, ['rev-parse', '--show-prefix'])
      // The row goes first: a crash between the two leaves a row without a ref, never the reverse.
      this.store.put({
        sessionId,
        ...turn,
        prefix: stdout.replace(/\r?\n$/, ''),
        gitCommonDir,
        state: 'kept'
      })
      await holdTurnTrees(turn.cwd, turnTreeRef(sessionId, turn.turnId), turn.fromTree, turn.toTree)
      const kept = this.store.list(sessionId).filter((row) => row.state === 'kept')
      for (const row of kept.slice(0, -(this.deps.limit ?? RETAINED_TURNS_PER_CHAT))) {
        this.store.setState(sessionId, row.turnId, 'expiring')
      }
      await this.deleteOwed(sessionId)
      await this.markExpiredCards(sessionId)
      return true
    }).catch((error: unknown) => {
      this.warn('keeping a turn snapshot failed', sessionId, error)
      return false
    })
  }

  async readRetainedTurnTrees(sessionId: string, turnId: string): Promise<RetainedTurnTrees> {
    try {
      const row = this.store.get(sessionId, turnId)
      if (!row || row.state === 'deleting') {
        return { ok: false, reason: 'not-retained' }
      }
      if (row.state !== 'kept') {
        return { ok: false, reason: 'expired' }
      }
      if (!(await exists(row.cwd)) || !(await exists(row.gitCommonDir))) {
        return { ok: false, reason: 'repo-missing' }
      }
      if (!(await hasTurnTreeRef(row.gitCommonDir, turnTreeRef(sessionId, turnId)))) {
        return { ok: false, reason: 'not-retained' }
      }
      const { fromTree, toTree, cwd, prefix } = row
      return { ok: true, fromTree, toTree, folder: cwd, prefix }
    } catch (error) {
      this.warn('reading a turn snapshot failed', sessionId, error)
      return { ok: false, reason: 'repo-missing' }
    }
  }

  /** Brings an opened chat's cards up to date with the turns that expired while they could not
   *  be written. */
  settleExpiredCards(sessionId: string): Promise<void> {
    return this.serialize(sessionId, () => this.markExpiredCards(sessionId))
  }

  /**
   * Drops a chat's snapshots and owed notes once the chat is gone. While it is still there, as
   * just before a purge, this only notes the purge, so a host that stops midway settles it at its
   * next start.
   */
  deleteSession(sessionId: string): Promise<void> {
    const gone = !this.deps.chatExists(sessionId)
    if (gone) {
      this.deleted.add(sessionId)
    }
    return this.serialize(sessionId, async () => {
      if (!this.store.writable) {
        return
      }
      if (!gone) {
        this.store.notePurge(sessionId)
        return
      }
      await this.markPurged(sessionId)
      await this.deleteOwed(sessionId)
    }).catch((error: unknown) => this.warn('deleting turn snapshots failed', sessionId, error))
  }

  /** Finishes what an earlier attempt, or an earlier run of the host, could not delete. */
  async drainPendingDeletes(): Promise<void> {
    try {
      if (!this.store.writable) {
        return
      }
      const purges = new Set(this.store.purgesNoted())
      const sessions = new Set([...purges, ...this.store.sessionsOwingDeletion()])
      await Promise.all(
        [...sessions].map((sessionId) =>
          this.serialize(sessionId, async () => {
            if (purges.has(sessionId)) {
              await this.settlePurge(sessionId)
            }
            await this.deleteOwed(sessionId)
          })
        )
      )
    } catch (error) {
      this.warn('deleting owed turn snapshots failed', undefined, error)
    }
  }

  private async settlePurge(sessionId: string): Promise<void> {
    if (this.deps.chatExists(sessionId)) {
      this.store.forgetPurge(sessionId)
    } else {
      await this.markPurged(sessionId)
    }
  }

  // The purge stays noted until all of this is done, so a host that stops midway repeats it.
  private async markPurged(sessionId: string): Promise<void> {
    this.store.markDeleting(sessionId)
    try {
      await this.deps.forgetChatNotes(sessionId)
      this.store.forgetPurge(sessionId)
    } catch (error) {
      this.warn('removing the notes of a purged chat failed', sessionId, error)
    }
  }

  /** Never throws: the trees are gone either way, and the next open or turn tries again. */
  private async markExpiredCards(sessionId: string): Promise<void> {
    try {
      const turnIds = this.store.writable ? this.store.expiredTurns(sessionId) : []
      if (turnIds.length > 0) {
        await this.deps.markCardsExpired(sessionId, turnIds)
      }
    } catch (error) {
      this.warn('marking expired turns on their cards failed', sessionId, error)
    }
  }

  dispose(): void {
    for (const timer of this.retries.values()) {
      clearTimeout(timer)
    }
    this.retries.clear()
  }

  private async deleteOwed(sessionId: string): Promise<void> {
    const repositories = new Map<string, TurnTreeRow[]>()
    for (const row of this.store.list(sessionId)) {
      if (row.state === 'expiring' || row.state === 'deleting') {
        const rows = repositories.get(row.gitCommonDir) ?? []
        repositories.set(row.gitCommonDir, [...rows, row])
      }
    }
    let failed = false
    for (const [gitCommonDir, rows] of repositories) {
      try {
        if (!(await exists(gitCommonDir))) {
          throw new Error(`the repository is not there: ${gitCommonDir}`)
        }
        await deleteTurnTreeRefs(
          gitCommonDir,
          rows.map((row) => turnTreeRef(sessionId, row.turnId)),
          rows.some((row) => row.state === 'deleting')
            ? turnTreeScopeRefPrefix(sessionId)
            : undefined
        )
        for (const row of rows) {
          if (row.state === 'deleting') {
            this.store.remove(sessionId, row.turnId)
          } else {
            this.store.setState(sessionId, row.turnId, 'expired')
          }
        }
      } catch (error) {
        failed = true
        this.warn('deleting turn snapshot refs failed; will retry', sessionId, error)
      }
    }
    if (failed) {
      this.scheduleRetry(sessionId)
    } else {
      this.attempts.delete(sessionId)
    }
  }

  private scheduleRetry(sessionId: string): void {
    const attempt = this.attempts.get(sessionId) ?? 0
    const delay = (this.deps.retryDelaysMs ?? RETRY_DELAYS_MS)[attempt]
    if (delay === undefined || this.retries.has(sessionId)) {
      return
    }
    this.attempts.set(sessionId, attempt + 1)
    const timer = setTimeout(() => {
      this.retries.delete(sessionId)
      if (this.store.writable) {
        void this.serialize(sessionId, () => this.deleteOwed(sessionId)).catch((error: unknown) =>
          this.warn('retrying a turn snapshot deletion failed', sessionId, error)
        )
      }
    }, delay)
    timer.unref?.()
    this.retries.set(sessionId, timer)
  }

  private serialize<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const run = (this.lanes.get(sessionId) ?? Promise.resolve()).then(task)
    const settled = run.catch(() => undefined)
    this.lanes.set(sessionId, settled)
    void settled.then(() => {
      if (this.lanes.get(sessionId) === settled) {
        this.lanes.delete(sessionId)
      }
    })
    return run
  }

  private warn(message: string, sessionId: string | undefined, error: unknown): void {
    this.deps.logger.warn(message, {
      scope: 'turn-snapshots',
      ...(sessionId === undefined ? {} : { sessionId }),
      error
    })
  }
}
