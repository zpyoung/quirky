import { randomUUID } from 'node:crypto'
import type { NeedsYouItem, NeedsYouStreamFrame } from '../../shared/needs-you/needs-you-types'
import type { NeedsYouLedger } from './needs-you-ledger'

const RECENT_CHANGES_MAX = 500

type Change = { seq: number; item: NeedsYouItem }

/**
 * The `needsYou.subscribe` stream of one host's ledger: every item it records and every change to
 * one, each with a cursor. A cursor from this run resumes after it. Any other cursor, or one older
 * than the retained changes, gets only `gap`: the client refetches with `needsYou.snapshot` and
 * subscribes again without a cursor, which replays the open items.
 */
export class NeedsYouFeed {
  private readonly runId = randomUUID().slice(0, 8)
  private seq = 0
  private readonly recent: Change[] = []
  private readonly subscribers = new Set<{ item(change: Change): void; gap(): void }>()
  private readonly stopListening: () => void
  private readonly stopPurge: () => void

  constructor(private readonly ledger: NeedsYouLedger) {
    this.stopListening = ledger.onChange((item) => this.record(item))
    this.stopPurge = ledger.onPurge((matches, removed) => this.purge(matches, removed))
  }

  dispose(): void {
    this.stopListening()
    this.stopPurge()
    this.subscribers.clear()
  }

  /**
   * Replays from `after` or from the open items, emits `ready`, then streams live changes until
   * the returned stop is called. Returns null after a `gap`, when nothing was subscribed.
   */
  subscribe(
    after: string | undefined,
    emit: (frame: NeedsYouStreamFrame) => void
  ): (() => void) | null {
    const live = {
      item: (change: Change) =>
        emit({ type: 'item', item: change.item, cursor: this.cursor(change.seq) }),
      gap: () => emit({ type: 'gap' })
    }
    if (after === undefined) {
      this.subscribers.add(live)
      const cursor = this.cursor(this.seq)
      for (const item of this.ledger.snapshot()) {
        emit({ type: 'item', item, cursor })
      }
    } else {
      const resumed = this.resumeFrom(after)
      if (resumed === null) {
        emit({ type: 'gap' })
        return null
      }
      this.subscribers.add(live)
      for (const change of resumed) {
        live.item(change)
      }
    }
    emit({ type: 'ready', cursor: this.cursor(this.seq) })
    return () => {
      this.subscribers.delete(live)
    }
  }

  private record(item: NeedsYouItem): void {
    this.seq += 1
    const change = { seq: this.seq, item }
    this.recent.push(change)
    if (this.recent.length > RECENT_CHANGES_MAX) {
      this.recent.shift()
    }
    for (const subscriber of this.subscribers) {
      subscriber.item(change)
    }
  }

  private purge(matches: (item: NeedsYouItem) => boolean, removed: boolean): void {
    if (!removed && !this.recent.some((change) => matches(change.item))) {
      return
    }
    // Existing clients already know how to rebuild their open items after a gap.
    this.recent.length = 0
    this.seq += 1
    const subscribers = [...this.subscribers]
    this.subscribers.clear()
    for (const subscriber of subscribers) {
      subscriber.gap()
    }
  }

  /** The changes after `after`, newest per item, or null when `after` can't be resumed from. */
  private resumeFrom(after: string): Change[] | null {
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
