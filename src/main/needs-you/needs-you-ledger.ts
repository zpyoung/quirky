import {
  AVATAR_BLOCKED_DEADLINE_MS,
  AVATAR_DELIVERY_DEADLINE_MS,
  AVATAR_RESOLVED_ITEM_RETENTION_MS,
  INBOX_ITEM_TITLE_MAX,
  REVIEWED_CHANGE_TEXT_MAX,
  type InboxItem,
  type InboxItemInput,
  type InboxItemState,
  type OwnerAnswerDelivery,
  type PendingOwnerAnswer,
  INBOX_ITEM_STATE_VALUES
} from '../../shared/avatar/avatar-types'
import { withoutOwnerAnswer } from '../../shared/avatar/avatar-owner-answer'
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
import { answerDeliveryOf, scrubbedOwnerAnswer } from './owner-answer-delivery'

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
    return item?.hostId === this.deps.hostId ? this.view(item) : null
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
    return this.ownItems(OPEN_STATES).map((item) => this.view(item))
  }

  /** Items that ended within the retention window, newest first. */
  recent(now: number): NeedsYouItem[] {
    const since = now - AVATAR_RESOLVED_ITEM_RETENTION_MS
    return this.ownItems(SETTLED_STATES)
      .filter((item) => item.updatedAt >= since)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((item) => this.view(item))
  }

  /** Any item by id, open or ended, including one mirrored here from a paired host. */
  get(itemId: string): NeedsYouItem | null {
    const item = this.deps.persistence.get(itemId)
    return item === null ? null : this.view(item)
  }

  /**
   * Takes the item for your answer before its action runs, so a source that resolves it meanwhile
   * cannot overwrite who answered. A second answer finds the first one's resolution and loses.
   */
  claim(
    itemId: string,
    resolution: NeedsYouResolution,
    ownerAnswer?: PendingOwnerAnswer
  ): NeedsYouClaim {
    const current = this.deps.persistence.get(itemId)
    if (current === null) {
      return { status: 'not-found' }
    }
    if (!OPEN_STATES.includes(current.state) || (current.resolution ?? null) !== null) {
      return { status: 'resolved', item: this.view(current) }
    }
    const [claimed] = this.deps.persistence.transition(
      [itemId],
      OPEN_STATES,
      (open) => ({ ...open, resolution }),
      ownerAnswer
    )
    return claimed === undefined
      ? { status: 'resolved', item: this.view(this.deps.persistence.get(itemId) ?? current) }
      : { status: 'claimed', item: this.view(claimed) }
  }

  /** Gives back a claim whose action failed, so the item can be answered again. */
  unclaim(itemId: string, resolution: NeedsYouResolution): void {
    // an accepted owner answer is delivered even when a later step fails
    if (this.deps.persistence.ownerAnswer(itemId)?.state === 'pending') {
      return
    }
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

  /** Every accepted owner answer this host still keeps, settled ones included. */
  ownerAnswers(): { item: InboxItem; ownerAnswer: OwnerAnswerDelivery }[] {
    return this.deps.persistence
      .ownerAnswers()
      .filter(({ item }) => item.hostId === this.deps.hostId)
  }

  /** This host's accepted owner answers that no plugin has confirmed, oldest first. */
  pendingOwnerAnswers(): { item: InboxItem; ownerAnswer: PendingOwnerAnswer }[] {
    return this.ownerAnswers()
      .flatMap(({ item, ownerAnswer }) =>
        ownerAnswer.state === 'pending' ? [{ item, ownerAnswer }] : []
      )
      .sort((a, b) => a.ownerAnswer.decidedAt - b.ownerAnswer.decidedAt)
  }

  /** Ends the wait for the listed deliveries and drops their content, in one write. */
  settleOwnerAnswers(
    deliveryIds: readonly string[],
    state: Exclude<OwnerAnswerDelivery['state'], 'pending'>
  ): void {
    const wanted = new Set(deliveryIds)
    const ids = this.pendingOwnerAnswers()
      .filter(({ ownerAnswer }) => wanted.has(ownerAnswer.deliveryId))
      .map(({ item }) => item.id)
    if (ids.length > 0) {
      const at = this.now()
      this.deps.persistence.changeOwnerAnswers(ids, (current) =>
        scrubbedOwnerAnswer(current, state, at)
      )
      for (const id of ids) {
        // the answer is already settled; a throw would tell the broker the write failed
        try {
          this.publish(id)
        } catch (error) {
          this.warn('a settled answer could not be published', {
            itemId: id,
            error: String(error)
          })
        }
      }
    }
  }

  /** The id of the newest item recorded under `holdKey`, open or ended. */
  newestItemId(holdKey: string): string | null {
    return this.deps.persistence.findByHoldKey(holdKey, INBOX_ITEM_STATE_VALUES)?.id ?? null
  }

  /**
   * Reopens open items you answered that carry no accepted answer, as an older release left them.
   * The choice is never inferred from the claim, so you answer again.
   */
  releaseUnprovenClaims(matches: (holdKey: string) => boolean): void {
    const ids = this.ownItems(OPEN_STATES)
      .filter(
        (item) =>
          item.resolution?.by === 'you' &&
          matches(item.holdKey) &&
          this.deps.persistence.ownerAnswer(item.id) === undefined
      )
      .map((item) => item.id)
    // even an empty write fails on a read-only database
    if (ids.length > 0) {
      this.deps.persistence.transition(ids, OPEN_STATES, (item) => ({ ...item, resolution: null }))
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
    const view = this.view(item)
    for (const listener of this.listeners) {
      try {
        listener(view)
      } catch (error) {
        this.warn('a ledger listener failed', { itemId: item.id, error: String(error) })
      }
    }
  }

  private view(item: InboxItem): NeedsYouItem {
    const view = needsYouItemView(withDerivedResolution(withoutOwnerAnswer(item)))
    const delivery =
      item.hostId === this.deps.hostId
        ? answerDeliveryOf(view, () => this.deps.persistence.ownerAnswer(item.id))
        : undefined
    return delivery === undefined ? view : { ...view, answerDelivery: delivery }
  }

  private warn(message: string, fields: Record<string, unknown>): void {
    if (this.deps.warn) {
      this.deps.warn(message, fields)
    } else {
      console.warn(`[needs-you] ${message}`, fields)
    }
  }
}

let activeLedger: NeedsYouLedger | null = null

/** This host's ledger, for sources that must not import the runtime. Null until startup builds it. */
export function getNeedsYouLedger(): NeedsYouLedger | null {
  return activeLedger
}

export function setNeedsYouLedger(ledger: NeedsYouLedger | null): void {
  activeLedger = ledger
}
