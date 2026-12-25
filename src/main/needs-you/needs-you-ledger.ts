import {
  AVATAR_BLOCKED_DEADLINE_MS,
  AVATAR_DELIVERY_DEADLINE_MS,
  AVATAR_RESOLVED_ITEM_RETENTION_MS,
  INBOX_ITEM_TITLE_MAX,
  REVIEWED_CHANGE_TEXT_MAX,
  type InboxItem,
  type InboxItemInput,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import {
  CHAT_PROSE_QUESTION_SOURCE_KIND,
  needsYouGroupOf,
  needsYouItemView,
  type NeedsYouAnswerer,
  type NeedsYouItem,
  type NeedsYouResolution,
  type NeedsYouSurface
} from '../../shared/needs-you/needs-you-types'
import { isJudgmentKind, type AvatarHold, type AvatarHoldPersistence } from '../avatar/avatar-hold'
import { isAvatarPullRequestReport } from '../avatar/avatar-follow-up-report'
import { clippedForNeedsYou } from '../../shared/needs-you/needs-you-text-clip'
import { createTimeOrderedId } from '../time-ordered-id'

const OPEN_STATES: readonly InboxItemState[] = ['direct', 'held', 'batched', 'delivered-direct']
const SETTLED_STATES: readonly InboxItemState[] = ['settled', 'resolved']

export type NeedsYouLedgerDeps = {
  /** The host's hold: judgment kinds are offered to it, and its own changes reach the ledger's listeners. */
  hold: AvatarHold
  /** The store the hold writes to, so every kind lives in the one inbox table or file. */
  persistence: AvatarHoldPersistence
  hostId: string
  now?: () => number
  warn?: (message: string, fields: Record<string, unknown>) => void
}

export type NeedsYouClaim =
  | { status: 'claimed'; item: NeedsYouItem }
  | { status: 'not-found' }
  /** Someone else's resolution already stands; `item` carries it. */
  | { status: 'resolved'; item: NeedsYouItem }

/** An item the avatar settled before resolutions were recorded still reads as settled by its rule. */
function withDerivedResolution(item: InboxItem): InboxItem {
  if ((item.resolution ?? null) !== null || item.state !== 'settled' || item.settledBy === null) {
    return item
  }
  return {
    ...item,
    resolution: { by: 'rule', ruleId: item.settledBy.ruleId, at: item.updatedAt }
  }
}

/** Keeps the Needs you fields inside their documented bounds; leaves every other field as given. */
function bounded(input: InboxItemInput): InboxItemInput {
  return {
    ...input,
    originalText: clippedForNeedsYou(input.originalText),
    ...(input.title === undefined ? {} : { title: input.title.slice(0, INBOX_ITEM_TITLE_MAX) }),
    ...(input.context === undefined
      ? {}
      : {
          context: clippedForNeedsYou(
            input.context,
            input.review === undefined ? undefined : REVIEWED_CHANGE_TEXT_MAX
          )
        }),
    ...(input.permissionWarning === undefined
      ? {}
      : { permissionWarning: clippedForNeedsYou(input.permissionWarning) })
  }
}

/** Stopping an idle agent leaves these waiting, so their source keeps reporting the wait you ended. */
function outlivesStop({ kind, source }: InboxItemInput): boolean {
  return kind === 'permission' || source.kind === CHAT_PROSE_QUESTION_SOURCE_KIND
}

/** One hold key can move on to another request: a terminal's next ask, or a chat's revised reply. */
function isSameRequest(ended: InboxItem, input: InboxItemInput): boolean {
  if (input.kind === 'permission') {
    return ended.originalText === input.originalText
  }
  const asked = input.source.chatPrompt
  const seen = ended.source.chatPrompt
  return asked !== undefined && seen?.epoch === asked.epoch && seen.revision === asked.revision
}

/** `item` without the claim `claim` made on it, for an action that failed. */
export function withClaimReleased(
  item: InboxItem,
  claim: NeedsYouResolution,
  now: number
): InboxItem {
  if (item.resolution?.at !== claim.at || item.resolution.by !== claim.by) {
    return item
  }
  // its source ended it while the action ran, so nobody answered it
  return { ...item, resolution: item.state === 'resolved' ? { by: 'source', at: now } : null }
}

/**
 * One host's attention ledger: every item that waits on you or is worth a look, whether or not the
 * avatar runs. It is the avatar's inbox generalized, not a second store. Judgment kinds go through
 * `AvatarHold.offer` unchanged, so the hold, its leases and the avatar's settlement behave as
 * before; every other kind is saved as `direct` in the same store.
 */
export class NeedsYouLedger {
  private readonly listeners = new Set<(item: NeedsYouItem) => void>()
  private readonly now: () => number
  private readonly stopHold: () => void

  constructor(private readonly deps: NeedsYouLedgerDeps) {
    this.now = deps.now ?? Date.now
    this.stopHold = deps.hold.onItem((item) => this.emit(item))
  }

  dispose(): void {
    this.stopHold()
    this.listeners.clear()
  }

  /**
   * Records an item that starts waiting on you. Never throws. Judgment kinds return the hold's
   * answer (`held` while the avatar has a live lease, and then the source skips its own alert);
   * every other kind is `direct`. An open item with the same `holdKey` is updated in place instead
   * of duplicated, except for judgment kinds, which keep the hold's first record.
   */
  record(input: InboxItemInput): 'held' | 'direct' {
    try {
      const item = bounded(input)
      return isJudgmentKind(item.kind) ? this.deps.hold.offer(item) : this.recordDirect(item)
    } catch (error) {
      this.warn('an item could not be recorded; its source notifies as usual', {
        holdKey: input.holdKey,
        error: String(error)
      })
      return 'direct'
    }
  }

  /**
   * Ends the wait of this host's open item under `holdKey`. The first resolution wins: an item
   * already carrying one keeps it. Unknown or already ended keys do nothing.
   */
  resolve(holdKey: string, resolution?: NeedsYouResolution): void {
    try {
      const item = this.deps.persistence.findByHoldKey(holdKey, OPEN_STATES)
      if (item !== null && item.hostId === this.deps.hostId) {
        this.finish(item, resolution)
      }
    } catch (error) {
      this.warn('an item could not be resolved', { holdKey, error: String(error) })
    }
  }

  openItemForHoldKey(holdKey: string): NeedsYouItem | null {
    const item = this.deps.persistence.findByHoldKey(holdKey, OPEN_STATES)
    return item?.hostId === this.deps.hostId ? toView(item) : null
  }

  /** A chat can publish a replacement under the same hold key while an older answer is in flight. */
  resolveItem(itemId: string): void {
    const item = this.deps.persistence.get(itemId)
    if (item?.hostId === this.deps.hostId && OPEN_STATES.includes(item.state)) {
      this.finish(item, undefined)
    }
  }

  /** `resolve` for every open item of this host whose key `matches`, for a source deleted with its items. */
  resolveWhere(
    matches: (holdKey: string, kind: InboxItem['kind']) => boolean,
    resolution?: NeedsYouResolution
  ): void {
    try {
      const open = this.ownItems(OPEN_STATES)
      for (const item of open.filter((each) => matches(each.holdKey, each.kind))) {
        this.finish(item, resolution)
      }
    } catch (error) {
      this.warn('items could not be resolved', { error: String(error) })
    }
  }

  /**
   * Clears updates, named or all, as `by` at `surface`. Blocking items are never cleared this way.
   * Returns how many updates left the list.
   */
  clearUpdates(
    target: { itemIds: string[] } | { all: true },
    by: NeedsYouAnswerer,
    surface?: NeedsYouSurface
  ): number {
    const updates = this.ownItems(OPEN_STATES).filter(
      (item) => needsYouGroupOf(item.kind, item.blocked) === 'update'
    )
    const wanted = 'all' in target ? updates : updates.filter((u) => target.itemIds.includes(u.id))
    const resolution: NeedsYouResolution = {
      by,
      ...(surface === undefined ? {} : { surface }),
      reason: 'cleared',
      at: this.now()
    }
    return wanted.filter((item) => this.finish(item, resolution)).length
  }

  /** Open items of this host, blocking and updates, held ones included, oldest first. */
  snapshot(): NeedsYouItem[] {
    return this.ownItems(OPEN_STATES).map(toView)
  }

  /** Items that ended within the retention window, newest first. */
  recent(now: number): NeedsYouItem[] {
    const since = now - AVATAR_RESOLVED_ITEM_RETENTION_MS
    return this.ownItems(SETTLED_STATES)
      .filter((item) => item.updatedAt >= since)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(toView)
  }

  /** Any item by id, open or ended, including one mirrored here from a paired host. */
  get(itemId: string): NeedsYouItem | null {
    const item = this.deps.persistence.get(itemId)
    return item === null ? null : toView(item)
  }

  /**
   * Takes the item for your answer before its action runs, so a source that resolves it meanwhile
   * cannot overwrite who answered. A second answer finds the first one's resolution and loses.
   */
  claim(itemId: string, resolution: NeedsYouResolution): NeedsYouClaim {
    const current = this.deps.persistence.get(itemId)
    if (current === null) {
      return { status: 'not-found' }
    }
    if (!OPEN_STATES.includes(current.state) || (current.resolution ?? null) !== null) {
      return { status: 'resolved', item: toView(current) }
    }
    const [claimed] = this.deps.persistence.transition([itemId], OPEN_STATES, (open) => ({
      ...open,
      resolution
    }))
    return claimed === undefined
      ? { status: 'resolved', item: toView(this.deps.persistence.get(itemId) ?? current) }
      : { status: 'claimed', item: toView(claimed) }
  }

  /** Gives back a claim whose action failed, so the item can be answered again. */
  unclaim(itemId: string, resolution: NeedsYouResolution): void {
    const [changed] = this.deps.persistence.transition(
      [itemId],
      [...OPEN_STATES, 'resolved'],
      (current) => withClaimReleased(current, resolution, this.now())
    )
    // listeners already heard it end as answered
    if (changed?.state === 'resolved') {
      this.publish(itemId)
    }
  }

  /** Tells listeners about an item changed outside the ledger, such as one the avatar settled. */
  publish(itemId: string): void {
    const item = this.deps.persistence.get(itemId)
    if (item !== null && item.hostId === this.deps.hostId) {
      this.emit(item)
    }
  }

  /** Called with each item this host records and each change to one. Returns the unsubscribe. */
  onChange(listener: (item: NeedsYouItem) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onPurge(
    listener: (matches: (item: NeedsYouItem) => boolean, removed: boolean) => void
  ): () => void {
    return this.deps.hold.onPurge(listener)
  }

  private recordDirect(input: InboxItemInput): 'direct' {
    const existing = this.deps.persistence.findByHoldKey(
      input.holdKey,
      input.kind === 'permission' ? [...OPEN_STATES, 'settled'] : OPEN_STATES
    )
    if (existing !== null && existing.hostId === this.deps.hostId) {
      if (existing.state === 'settled') {
        return 'direct'
      }
      const [updated] = this.deps.persistence.transition([existing.id], OPEN_STATES, (open) => ({
        ...open,
        originalText: input.originalText,
        blocked: input.blocked,
        informational: input.informational,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.context === undefined ? {} : { context: input.context }),
        ...(input.permissionWarning === undefined
          ? {}
          : { permissionWarning: input.permissionWarning }),
        ...(input.commandClipped === undefined ? {} : { commandClipped: input.commandClipped }),
        ...(input.command === undefined ? {} : { command: input.command }),
        ...(input.answerOptions === undefined ? {} : { answerOptions: input.answerOptions }),
        ...(input.origin === undefined ? {} : { origin: input.origin })
      }))
      if (updated !== undefined) {
        this.emit(updated)
      }
      return 'direct'
    }
    if (outlivesStop(input) && this.youWithdrew(input)) {
      return 'direct'
    }
    const at = this.now()
    const saved = this.deps.persistence.save({
      ...input,
      id: createTimeOrderedId('itm_', at),
      hostId: this.deps.hostId,
      remoteItemId: null,
      summary: null,
      deadlineAt: at + (input.blocked ? AVATAR_BLOCKED_DEADLINE_MS : AVATAR_DELIVERY_DEADLINE_MS),
      state: 'direct',
      batchId: null,
      settledBy: null,
      createdAt: at,
      updatedAt: at
    })
    this.emit(saved)
    return 'direct'
  }

  private youWithdrew(input: InboxItemInput): boolean {
    const ended = this.deps.persistence.findByHoldKey(input.holdKey, ['resolved'])
    return (
      ended?.hostId === this.deps.hostId &&
      ended.resolution?.by === 'you' &&
      ended.resolution.reason === 'withdrawn' &&
      isSameRequest(ended, input)
    )
  }

  /**
   * Moves an open item to `resolved` carrying the first resolution it gets. The resolution is
   * stored before the state moves, so the change listeners hear one item that has both.
   */
  private finish(item: InboxItem, resolution: NeedsYouResolution | undefined): boolean {
    const { persistence, hold } = this.deps
    const decided: NeedsYouResolution = resolution ?? { by: 'source', at: this.now() }
    const [tagged] = persistence.transition([item.id], OPEN_STATES, (open) => ({
      ...open,
      resolution: open.resolution ?? decided
    }))
    if (tagged === undefined) {
      return false
    }
    if (isJudgmentKind(item.kind)) {
      hold.resolveHoldKey(item.holdKey)
      return persistence.get(item.id)?.state === 'resolved'
    }
    const [ended] = persistence.transition([item.id], OPEN_STATES, (open) => ({
      ...open,
      state: 'resolved'
    }))
    if (ended === undefined) {
      return false
    }
    this.emit(ended)
    return true
  }

  private ownItems(states: readonly InboxItemState[]): InboxItem[] {
    return this.deps.hold.items(states).filter((item) => !isAvatarPullRequestReport(item))
  }

  private emit(item: InboxItem): void {
    if (item.hostId !== this.deps.hostId || isAvatarPullRequestReport(item)) {
      return
    }
    const view = toView(item)
    for (const listener of this.listeners) {
      try {
        listener(view)
      } catch (error) {
        this.warn('a ledger listener failed', { itemId: item.id, error: String(error) })
      }
    }
  }

  private warn(message: string, fields: Record<string, unknown>): void {
    if (this.deps.warn) {
      this.deps.warn(message, fields)
    } else {
      console.warn(`[needs-you] ${message}`, fields)
    }
  }
}

function toView(item: InboxItem): NeedsYouItem {
  return needsYouItemView(withDerivedResolution(item))
}

let activeLedger: NeedsYouLedger | null = null

/** This host's ledger, for sources that must not import the runtime. Null until startup builds it. */
export function getNeedsYouLedger(): NeedsYouLedger | null {
  return activeLedger
}

export function setNeedsYouLedger(ledger: NeedsYouLedger | null): void {
  activeLedger = ledger
}
