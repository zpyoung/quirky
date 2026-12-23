import type { TurnChangesWriter } from '../../../../shared/turn-changes-review'
import type { WorkspaceTreeSnapshot } from '../../../git/turn-tree-snapshot'

/** How long a send waits for the tree its turn would be reverted to. */
export const TURN_START_SNAPSHOT_WAIT_MS = 5_000

// A send the agent refuses after admitting it is never claimed, so the unclaimed are bounded.
const MAX_UNCLAIMED_PER_CHAT = 8

export type TurnStartSource = {
  /** The tree as it stands; null when this host has no directory for the chat. */
  take: () => Promise<WorkspaceTreeSnapshot | null>
  writersAtSend: Promise<TurnChangesWriter[]>
}

export type TurnStartSnapshot = {
  /** Host clock when the snapshot was asked for. */
  takenAt: number
  /** `late` and `failed` carry no tree: nothing may be reverted to it. */
  outcome: 'ready' | 'late' | 'failed'
  snapshot?: Exclude<WorkspaceTreeSnapshot, { failed: string }>
  /** Another turn ended after this was taken, so the tree predates that turn's changes. */
  overtaken: boolean
  writersAtSend: Promise<TurnChangesWriter[]>
  failure?: string
}

/**
 * The trees taken before sends were dispatched, each held under the journal key of its send until
 * the turn that names that send claims it. A turn naming any other send gets nothing.
 */
export class TurnStartSnapshots {
  private readonly chats = new Map<string, Map<string, TurnStartSnapshot>>()

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Resolves once the tree is written, the wait ran out, or the send was cancelled. Never rejects. */
  async capture(
    sessionId: string,
    userItemId: string,
    source: TurnStartSource,
    signal?: AbortSignal
  ): Promise<TurnStartSnapshot> {
    const entry: TurnStartSnapshot = {
      takenAt: this.now(),
      outcome: 'late',
      overtaken: false,
      writersAtSend: source.writersAtSend
    }
    this.hold(sessionId, userItemId, entry)
    const gaveUp = Promise.withResolvers<'gave-up'>()
    const giveUp = (): void => gaveUp.resolve('gave-up')
    const timer = setTimeout(giveUp, TURN_START_SNAPSHOT_WAIT_MS)
    signal?.addEventListener('abort', giveUp, { once: true })
    if (signal?.aborted) {
      giveUp()
    }
    const taken = Promise.resolve()
      .then(source.take)
      .catch((error: unknown) => ({
        failed: error instanceof Error ? error.message : String(error)
      }))
      .then((snapshot) => ({ snapshot }))
    try {
      const first = await Promise.race([taken, gaveUp.promise])
      if (first === 'gave-up') {
        return entry
      }
      const { snapshot } = first
      if (snapshot === null) {
        this.discard(sessionId, userItemId)
      } else if ('failed' in snapshot) {
        entry.outcome = 'failed'
        entry.failure = snapshot.failed
      } else {
        entry.outcome = 'ready'
        entry.snapshot = snapshot
      }
      return entry
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', giveUp)
    }
  }

  /** The tree taken for the send `userItemId` names, handed out once. */
  claim(sessionId: string, userItemId: string): TurnStartSnapshot | null {
    const entry = this.chats.get(sessionId)?.get(userItemId) ?? null
    this.discard(sessionId, userItemId)
    return entry
  }

  /** A turn of this chat ended: every tree still waiting for its own turn is now too old. */
  turnEnded(sessionId: string): void {
    for (const entry of this.chats.get(sessionId)?.values() ?? []) {
      entry.overtaken = true
    }
  }

  discard(sessionId: string, userItemId: string): void {
    const chat = this.chats.get(sessionId)
    chat?.delete(userItemId)
    if (chat?.size === 0) {
      this.chats.delete(sessionId)
    }
  }

  forget(sessionId: string): void {
    this.chats.delete(sessionId)
  }

  private hold(sessionId: string, userItemId: string, entry: TurnStartSnapshot): void {
    const chat = this.chats.get(sessionId) ?? new Map<string, TurnStartSnapshot>()
    this.chats.set(sessionId, chat)
    chat.delete(userItemId)
    chat.set(userItemId, entry)
    for (const oldest of [...chat.keys()].slice(0, -MAX_UNCLAIMED_PER_CHAT)) {
      chat.delete(oldest)
    }
  }
}
