// What a client does with the owner's last seen reply: where the unread line goes for this visit,
// which later reply the reader has now seen, and when to tell the host. Pure apart from the write
// and the timers a client hands in, so desktop and phone place and advance it by the same rules.

import {
  agentJournalItemPosition,
  compareAgentJournalPositions
} from './agent-session-journal-position'
import {
  isAgentSessionReplyItem,
  type AgentSessionMarkReadReply,
  type AgentSessionReadPosition,
  type AgentSessionReadPositionReply
} from './agent-session-read-position'
import { isRootAgentJournalItem } from './agent-session-journal-producer'
import type { AgentJournalPosition, AgentJournalRenderItem } from './agent-session-journal-types'
import type { NativeChatMessage } from './native-chat-types'

/** One assistant reply in the loaded window, in journal order. Only a settled reply can be read. */
export type NativeChatReadReply = {
  itemId: string
  position: AgentJournalPosition
  settled: boolean
}

/** Where this visit draws the unread line. `pending`: the host named a first unread reply that is
 *  not loaded yet, or the loaded window cannot yet prove which reply comes first. */
export type NativeChatUnreadAnchor =
  | { kind: 'none' }
  | { kind: 'pending'; itemId?: string }
  | { kind: 'placed'; itemId: string }

export const NO_NATIVE_CHAT_UNREAD_ANCHOR: NativeChatUnreadAnchor = { kind: 'none' }

/** The loaded window as the read rules see it. `complete`: nothing older is left to load, so a
 *  gap before the first loaded reply cannot hide another reply. */
export type NativeChatReadWindow = {
  replies: readonly NativeChatReadReply[]
  complete: boolean
}

/** The replies among journal items, in journal order. */
export function nativeChatReadReplies(
  items: readonly AgentJournalRenderItem[]
): NativeChatReadReply[] {
  return items
    .filter(isAgentSessionReplyItem)
    .map((item) => ({
      itemId: item.itemId,
      position: agentJournalItemPosition(item),
      settled: item.body.kind !== 'message' || item.body.state !== 'running'
    }))
    .sort((a, b) => compareAgentJournalPositions(a.position, b.position))
}

/** The replies among projected transcript rows, in journal order: a root assistant row with
 *  prose, as the host counts one. Rows the journal does not place are never replies. */
export function nativeChatReadRepliesFromMessages(
  messages: readonly NativeChatMessage[]
): NativeChatReadReply[] {
  const replies: NativeChatReadReply[] = []
  for (const message of messages) {
    const position = message.journalPosition
    if (
      position &&
      message.role === 'assistant' &&
      isRootAgentJournalItem(message) &&
      message.blocks.some(
        (block) =>
          block.type === 'text' && block.presentation === undefined && block.text.trim() !== ''
      )
    ) {
      replies.push({ itemId: message.id, position, settled: message.state !== 'running' })
    }
  }
  return replies.sort((a, b) => compareAgentJournalPositions(a.position, b.position))
}

function laterOf(
  a: AgentSessionReadPosition | null,
  b: AgentSessionReadPosition | null
): AgentSessionReadPosition | null {
  if (!a || !b) {
    return a ?? b
  }
  return compareAgentJournalPositions(b.position, a.position) > 0 ? b : a
}

/** Index of the first loaded reply after `position`, when the window proves nothing unloaded sits
 *  between them; -1 when the window proves no reply follows it; null without that proof. An empty
 *  window proves nothing until it is complete. */
function firstLoadedAfter(
  window: NativeChatReadWindow,
  position: AgentJournalPosition,
  knownNext: string | null | undefined
): number | null {
  const { replies } = window
  const index = replies.findIndex(
    (reply) => compareAgentJournalPositions(reply.position, position) > 0
  )
  if (index === -1) {
    return replies.length > 0 || window.complete ? -1 : null
  }
  return index > 0 || window.complete || replies[index]!.itemId === knownNext ? index : null
}

/**
 * Where the unread line goes, from the host's answer when the chat opened: before the first reply
 * after the saved one. Nothing for an older host (`reply` null), a chat with no saved place in the
 * live epoch, or one read to its end. A page edge is never taken for the first unread reply: that
 * needs the host's naming of it, or a loaded reply at or before the saved one.
 */
export function resolveNativeChatUnreadAnchor(
  reply: AgentSessionReadPositionReply | null,
  epoch: string,
  window: NativeChatReadWindow
): NativeChatUnreadAnchor {
  const saved = reply?.position
  if (!reply || !saved || saved.epoch !== epoch || reply.firstUnreadReplyItemId === null) {
    return NO_NATIVE_CHAT_UNREAD_ANCHOR
  }
  const named = reply.firstUnreadReplyItemId
  if (named !== undefined) {
    return window.replies.some((each) => each.itemId === named)
      ? { kind: 'placed', itemId: named }
      : { kind: 'pending', itemId: named }
  }
  const index = firstLoadedAfter(window, saved.position, undefined)
  if (index === -1) {
    return NO_NATIVE_CHAT_UNREAD_ANCHOR
  }
  return index === null
    ? { kind: 'pending' }
    : { kind: 'placed', itemId: window.replies[index]!.itemId }
}

/**
 * The furthest reply the reader has now read: the run of settled, seen replies that continues
 * straight on from `from` in journal order. With no saved place, the earliest seen reply starts
 * the run, so history the reader opened onto is never marked new. Null when nothing advances.
 */
export function nativeChatReadAdvance(
  window: NativeChatReadWindow,
  epoch: string,
  from: AgentSessionReadPosition | null,
  seen: ReadonlySet<string>,
  knownNext?: string | null
): AgentSessionReadPosition | null {
  const { replies } = window
  const start =
    from && from.epoch === epoch
      ? firstLoadedAfter(window, from.position, knownNext)
      : replies.findIndex((reply) => reply.settled && seen.has(reply.itemId))
  if (start === null || start === -1) {
    return null
  }
  let last: NativeChatReadReply | null = null
  for (let at = start; at < replies.length; at += 1) {
    const reply = replies[at]!
    if (!reply.settled || !seen.has(reply.itemId)) {
      break
    }
    last = reply
  }
  return last ? { epoch, itemId: last.itemId, position: last.position } : null
}

export type NativeChatReadTrackerOptions = {
  epoch: string
  /** The host's answer when the chat opened; null for a host without read positions. */
  opened: AgentSessionReadPositionReply | null
  write: (position: AgentSessionReadPosition) => Promise<AgentSessionMarkReadReply | null>
  /** Called when the line's anchor changes. */
  onAnchor: (anchor: NativeChatUnreadAnchor) => void
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
  /** How long seen replies gather before one write. */
  coalesceMs?: number
  /** How long a failed write waits before it is tried again. */
  retryMs?: number
}

const COALESCE_MS = 1_500
const RETRY_MS = 15_000

/**
 * One visit's read state for one chat and journal epoch. Places the unread line once and keeps it
 * for the visit; gathers what the foreground reader sees, and writes the furthest contiguous read
 * reply to the host, at most one write in flight. A failed write is retried for this epoch only;
 * a new epoch or session needs a new tracker, and reopening the chat reads the host again.
 */
export class NativeChatReadTracker {
  private readonly epoch: string
  private readonly opened: AgentSessionReadPositionReply | null
  private readonly options: NativeChatReadTrackerOptions
  private anchorState: NativeChatUnreadAnchor = NO_NATIVE_CHAT_UNREAD_ANCHOR
  private anchorFinal = false
  private window: NativeChatReadWindow = { replies: [], complete: false }
  private readonly seen = new Set<string>()
  /** The furthest place the host has accepted. */
  private confirmed: AgentSessionReadPosition | null
  /** A later place waiting to be written. */
  private wanted: AgentSessionReadPosition | null = null
  private inFlight = false
  private timer: unknown = null
  /** `leaving`: the visit ended and what waits is sent once; `stopped`: nothing more is sent. */
  private state: 'open' | 'leaving' | 'stopped' = 'open'

  constructor(options: NativeChatReadTrackerOptions) {
    this.options = options
    this.epoch = options.epoch
    this.opened = options.opened
    const saved = options.opened?.position ?? null
    this.confirmed = saved && saved.epoch === options.epoch ? saved : null
  }

  get anchor(): NativeChatUnreadAnchor {
    return this.anchorState
  }

  /** Whether this host keeps read positions; an older one is never written to. */
  get writes(): boolean {
    return this.opened !== null && this.state === 'open'
  }

  /** The loaded window changed: an older page, a new or settled reply. */
  setWindow(window: NativeChatReadWindow): void {
    this.window = window
    if (!this.anchorFinal) {
      const next = resolveNativeChatUnreadAnchor(this.opened, this.epoch, window)
      this.anchorFinal = next.kind !== 'pending'
      if (!sameAnchor(next, this.anchorState)) {
        this.anchorState = next
        this.options.onAnchor(next)
      }
    }
    this.advance()
  }

  /** Replies whose end the foreground reader has in view. Callers gate on foreground; a reply
   *  still streaming is not seen until its end is in view after it settles. */
  see(itemIds: Iterable<string>): void {
    const settled = new Set(
      this.window.replies.flatMap((reply) => (reply.settled ? [reply.itemId] : []))
    )
    let added = false
    for (const id of itemIds) {
      if (settled.has(id) && !this.seen.has(id)) {
        this.seen.add(id)
        added = true
      }
    }
    if (added) {
      this.advance()
    }
  }

  /** Sends what is waiting now, as when the reader leaves the chat or hides it. */
  flush(): void {
    this.cancelTimer()
    void this.send()
  }

  /** Ends the visit: what is waiting is sent once, and nothing is retried after. */
  close(): void {
    if (this.state !== 'open') {
      return
    }
    this.state = 'leaving'
    this.flush()
  }

  /** Ends the visit without writing, as when the epoch the reads belong to is replaced. */
  discard(): void {
    this.cancelTimer()
    this.state = 'stopped'
    this.wanted = null
  }

  private advance(): void {
    if (!this.writes) {
      return
    }
    const from = laterOf(this.confirmed, this.wanted)
    const { opened } = this
    // the host named the reply after its saved place, which bridges a gap before the loaded page
    const knownNext =
      from !== null && opened !== null && from === opened.position
        ? opened.firstUnreadReplyItemId
        : undefined
    const candidate = nativeChatReadAdvance(this.window, this.epoch, from, this.seen, knownNext)
    if (
      !candidate ||
      (from && compareAgentJournalPositions(candidate.position, from.position) <= 0)
    ) {
      return
    }
    this.wanted = candidate
    this.schedule(this.options.coalesceMs ?? COALESCE_MS)
  }

  private schedule(ms: number): void {
    if (this.timer !== null || this.state !== 'open') {
      return
    }
    const setTimer = this.options.setTimer ?? ((run, delay) => setTimeout(run, delay))
    this.timer = setTimer(() => {
      this.timer = null
      void this.send()
    }, ms)
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      ;(this.options.clearTimer ?? ((timer) => clearTimeout(timer as never)))(this.timer)
      this.timer = null
    }
  }

  private async send(): Promise<void> {
    const sending = this.wanted
    if (this.inFlight || !sending || this.state === 'stopped' || this.opened === null) {
      return
    }
    this.inFlight = true
    let failed = false
    try {
      const reply = await this.options.write(sending)
      const accepted = reply?.position ?? null
      if (reply === null || (accepted && accepted.epoch !== this.epoch)) {
        // the host no longer keeps this epoch's place, or no longer answers: stop for this visit
        this.discard()
      } else if (accepted) {
        this.confirmed = laterOf(this.confirmed, accepted)
      }
    } catch {
      failed = true
    } finally {
      this.inFlight = false
    }
    if (failed) {
      this.schedule(this.options.retryMs ?? RETRY_MS)
      return
    }
    // the host's answer settles what was sent, accepted or refused; only a later reply goes next
    const wanted = this.wanted === sending ? null : this.wanted
    this.wanted =
      wanted &&
      (!this.confirmed ||
        compareAgentJournalPositions(wanted.position, this.confirmed.position) > 0)
        ? wanted
        : null
    if (this.wanted && this.state === 'leaving') {
      void this.send()
    } else if (this.wanted) {
      this.schedule(0)
    }
  }
}

/** The reply the line sits above, once this visit has placed it. */
export function nativeChatUnreadItemId(anchor: NativeChatUnreadAnchor): string | null {
  return anchor.kind === 'placed' ? anchor.itemId : null
}

function anchorItemId(anchor: NativeChatUnreadAnchor): string | undefined {
  return anchor.kind === 'none' ? undefined : anchor.itemId
}

function sameAnchor(a: NativeChatUnreadAnchor, b: NativeChatUnreadAnchor): boolean {
  return a.kind === b.kind && anchorItemId(a) === anchorItemId(b)
}

/** Where a reply's last line ends on screen, and the part of the screen nothing covers. */
export type NativeChatReplyEnd = { itemId: string; bottom: number }
export type NativeChatReadView = { top: number; bottom: number }

/** One pixel of give, so a reply ending exactly on the viewport's edge still counts as seen. */
const END_SLOP = 1

/**
 * The replies a reader has just seen: those whose end sits inside the uncovered viewport, so a
 * tall bubble counts only once its last line is in view. Nothing while the reader is away: a
 * hidden tab, a backgrounded phone or a covered pane sees nothing.
 */
export function nativeChatRepliesSeen(
  foreground: boolean,
  view: NativeChatReadView,
  ends: Iterable<NativeChatReplyEnd>
): string[] {
  if (!foreground || view.bottom <= view.top) {
    return []
  }
  const seen: string[] = []
  for (const { itemId, bottom } of ends) {
    if (bottom > view.top && bottom <= view.bottom + END_SLOP) {
      seen.push(itemId)
    }
  }
  return seen
}
