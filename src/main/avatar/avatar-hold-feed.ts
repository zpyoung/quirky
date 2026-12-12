import { randomUUID } from 'node:crypto'
import { INBOX_ITEM_STATE_VALUES, type InboxItem } from '../../shared/avatar/avatar-types'
import type { NeedsYouItem } from '../../shared/needs-you/needs-you-types'
import type { AvatarInboxSubscribeEvent } from '../../shared/rpc-contract/avatar-params'
import { isJudgmentKind, type AvatarHold } from './avatar-hold'

export type AvatarHoldFeedDeps = {
  /**
   * The host ledger's changes, for the direct kinds the hold never emits. Judgment kinds arrive
   * through the hold and are ignored here, so one change never streams twice.
   */
  onLedgerChange?: (listener: (item: NeedsYouItem) => void) => () => void
}

const RECENT_CHANGES_MAX = 500

type Change = { seq: number; item: InboxItem }

/**
 * The `avatarInbox.subscribe` stream of one host's hold: every item it records and every change to
 * one, each with a cursor, plus the direct kinds the ledger records outside the hold. A cursor
 * from this run resumes after it; any other cursor, or one older than the retained changes, gets
 * `gap` and a full snapshot, which a mirror upserts by item id.
 */
export class AvatarHoldFeed {
  private readonly runId = randomUUID().slice(0, 8)
  private seq = 0
  private readonly recent: Change[] = []
  private readonly subscribers = new Set<(event: AvatarInboxSubscribeEvent) => void>()
  private readonly stopListening: () => void
  private readonly stopDirect: (() => void) | null
  private readonly stopPurge: () => void

  constructor(
    private readonly hold: AvatarHold,
    deps: AvatarHoldFeedDeps = {}
  ) {
    this.stopListening = hold.onItem((item) => this.record(item))
    this.stopDirect = deps.onLedgerChange?.((item) => this.recordDirect(item)) ?? null
    this.stopPurge = hold.onPurge((matches, removed) => {
      if (!removed && !this.recent.some((change) => matches(change.item))) {
        return
      }
      this.recent.length = 0
      this.seq += 1
      // Live mirrors keep purged copies forever unless told to rebuild, so resend the snapshot.
      const cursor = this.cursor(this.seq)
      const items = this.hold.items(INBOX_ITEM_STATE_VALUES)
      for (const emit of this.subscribers) {
        emit({ kind: 'gap' })
        for (const item of items) {
          emit({ kind: 'item', item, cursor })
        }
        emit({ kind: 'ready', cursor })
      }
    })
  }

  dispose(): void {
    this.stopListening()
    this.stopDirect?.()
    this.stopPurge()
    this.subscribers.clear()
  }

  /** Replays from `after`, emits `ready`, then streams live changes until the returned stop is called. */
  subscribe(
    after: string | undefined,
    emit: (event: AvatarInboxSubscribeEvent) => void
  ): () => void {
    this.subscribers.add(emit)
    const resumed = this.resumeFrom(after)
    if (resumed === null) {
      if (after !== undefined) {
        emit({ kind: 'gap' })
      }
      const cursor = this.cursor(this.seq)
      for (const item of this.hold.items(INBOX_ITEM_STATE_VALUES)) {
        emit({ kind: 'item', item, cursor })
      }
    } else {
      for (const change of resumed) {
        emit({ kind: 'item', item: change.item, cursor: this.cursor(change.seq) })
      }
    }
    emit({ kind: 'ready', cursor: this.cursor(this.seq) })
    return () => {
      this.subscribers.delete(emit)
    }
  }

  /** A ledger change: direct kinds stream as their stored row; judgment kinds already came via the hold. */
  private recordDirect(item: NeedsYouItem): void {
    if (isJudgmentKind(item.kind)) {
      return
    }
    const {
      group: _group,
      answerShape: _answerShape,
      counted: _counted,
      waitStartAt: _waitStartAt,
      ...row
    } = item
    this.record(row)
  }

  private record(item: InboxItem): void {
    this.seq += 1
    const change = { seq: this.seq, item }
    this.recent.push(change)
    if (this.recent.length > RECENT_CHANGES_MAX) {
      this.recent.shift()
    }
    for (const emit of this.subscribers) {
      emit({ kind: 'item', item: change.item, cursor: this.cursor(change.seq) })
    }
  }

  /** The changes after `after`, newest per item, or null when `after` can't be resumed from. */
  private resumeFrom(after: string | undefined): Change[] | null {
    if (after === undefined) {
      return null
    }
    const [runId, seqText] = after.split(':')
    const seq = Number(seqText)
    if (runId !== this.runId || !Number.isInteger(seq) || seq > this.seq) {
      return null
    }
    const oldest = this.recent[0]?.seq ?? this.seq + 1
    if (seq + 1 < oldest) {
      return null
    }
    const latest = new Map<string, Change>()
    for (const change of this.recent) {
      if (change.seq > seq) {
        latest.delete(change.item.id)
        latest.set(change.item.id, change)
      }
    }
    return [...latest.values()]
  }

  private cursor(seq: number): string {
    return `${this.runId}:${seq}`
  }
}
