import { randomUUID } from 'node:crypto'
import { withoutOwnerAnswer } from '../../shared/avatar/avatar-owner-answer'
import { INBOX_ITEM_STATE_VALUES, type InboxItem } from '../../shared/avatar/avatar-types'
import type { AvatarInboxSubscribeEvent } from '../../shared/rpc-contract/avatar-params'
import type { AvatarHold } from './avatar-hold'

const RECENT_CHANGES_MAX = 500

type Change = { seq: number; item: InboxItem }

/**
 * The `avatarInbox.subscribe` stream of one host's hold: every item it records and every change to
 * one, each with a cursor. A cursor from this run resumes after it; any other cursor, or one older
 * than the retained changes, gets `gap` and a full snapshot, which a mirror upserts by item id.
 */
export class AvatarHoldFeed {
  private readonly runId = randomUUID().slice(0, 8)
  private seq = 0
  private readonly recent: Change[] = []
  private readonly subscribers = new Set<(change: Change) => void>()
  private readonly stopListening: () => void
  private readonly stopPurge: () => void

  constructor(private readonly hold: AvatarHold) {
    this.stopListening = hold.onItem((item) => this.record(item))
    this.stopPurge = hold.onPurge((matches, removed) => {
      if (removed || this.recent.some((change) => matches(change.item))) {
        this.recent.length = 0
        this.seq += 1
      }
    })
  }

  dispose(): void {
    this.stopListening()
    this.stopPurge()
    this.subscribers.clear()
  }

  /** Replays from `after`, emits `ready`, then streams live changes until the returned stop is called. */
  subscribe(
    after: string | undefined,
    emit: (event: AvatarInboxSubscribeEvent) => void
  ): () => void {
    const live = (change: Change): void => {
      emit({ kind: 'item', item: change.item, cursor: this.cursor(change.seq) })
    }
    this.subscribers.add(live)
    const resumed = this.resumeFrom(after)
    if (resumed === null) {
      if (after !== undefined) {
        emit({ kind: 'gap' })
      }
      const cursor = this.cursor(this.seq)
      for (const item of this.hold.items(INBOX_ITEM_STATE_VALUES)) {
        emit({ kind: 'item', item: withoutOwnerAnswer(item), cursor })
      }
    } else {
      for (const change of resumed) {
        live(change)
      }
    }
    emit({ kind: 'ready', cursor: this.cursor(this.seq) })
    return () => {
      this.subscribers.delete(live)
    }
  }

  private record(item: InboxItem): void {
    this.seq += 1
    const change = { seq: this.seq, item: withoutOwnerAnswer(item) }
    this.recent.push(change)
    if (this.recent.length > RECENT_CHANGES_MAX) {
      this.recent.shift()
    }
    for (const subscriber of this.subscribers) {
      subscriber(change)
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
