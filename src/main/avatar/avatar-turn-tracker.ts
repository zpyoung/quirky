import type {
  AvatarLogEntry,
  AvatarTurnOriginRecord,
  InboxBatch,
  InboxItem
} from '../../shared/avatar/avatar-types'
import type { AgentSessionStatusEvent } from '../../shared/agent-session-wire'
import type { AvatarTurnContext } from './avatar-gate'
import { readAvatarTail } from './avatar-host-turns'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import type { AvatarGateHoldIds } from './avatar-gate-hold-ids'
import { AVATAR_HELD_CALL_METHOD } from './avatar-held-call-reply'
import {
  AVATAR_SEED_WAKE_ID,
  AVATAR_STEER_WAKE_ID,
  type AvatarSessionHost
} from './avatar-runtime-ports'
import {
  inboxBatchTargetKeys,
  personSentTurn,
  runningAvatarTurn,
  sendOpenedTurn,
  turnClientMessageId,
  userTurnText
} from './avatar-turn-reading'

export type AvatarTurnTrackerDeps = {
  sessionId(): string | null
  host(): AvatarSessionHost | null
  pendingWakes(): Record<string, string>
  /** Persists the turn's origin and the wakes still waiting for a turn. */
  record(turnId: string, origin: AvatarTurnOriginRecord, pendingWakes: Record<string, string>): void
  /** Inbox items in these states, for a batch whose targets this process didn't see woken. */
  inboxItems(states: InboxItem['state'][]): InboxItem[]
  inboxItem(itemId: string): InboxItem | null
  /** The avatar gate's own cards; without it no approval carries a standing rule into a turn. */
  ownHolds?: Pick<AvatarGateHoldIds, 'targetKeyOf' | 'approvedTargetKeyOf'>
  /** A wake has reached a running turn, so report-only items no longer need a hold. */
  onBatchDelivered?: (items: readonly InboxItem[]) => void
  warn(message: string, fields: Record<string, unknown>): void
}

const REMEMBERED_STEERS = 16

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Tells which turn the avatar is in and who started it. A turn is `inbox` when its root send is a
 * pending wake or the launch's seed, and `user` only when you sent it, a queued message of yours
 * included. Any other turn reads as `inbox` with no batch, so its text can never widen the scope.
 */
export class AvatarTurnTracker {
  private turn: AvatarTurnContext | null = null
  private reading: Promise<void> | null = null
  private reread = false
  private launchSeedPending = false
  private readonly batches = new Map<string, readonly InboxItem[]>()
  private readonly approvals = new Map<string, string[]>()
  private readonly steerApprovals = new Map<string, string[]>()

  constructor(private readonly deps: AvatarTurnTrackerDeps) {}

  current(): AvatarTurnContext | null {
    return this.turn
  }

  /** The next turn with no pending wake is the launch's own seed, sent as the chat's first message. */
  expectLaunchSeed(): void {
    this.launchSeedPending = true
  }

  rememberBatch(batch: Pick<InboxBatch, 'batchId' | 'items' | 'userActions'>): void {
    this.batches.set(batch.batchId, batch.items)
    const approved = batch.userActions.flatMap((entry) => this.approvedOwnHold(entry))
    if (approved.length > 0) {
      this.approvals.set(batch.batchId, approved)
    } else {
      this.approvals.delete(batch.batchId)
    }
  }

  /** A steer about to go under this operation id; only a turn that exact send opens gets its approvals. */
  rememberSteer(operationId: string, userActions: readonly AvatarLogEntry[]): void {
    const approved = userActions.flatMap((entry) => this.approvedOwnHold(entry))
    if (approved.length === 0) {
      return
    }
    this.steerApprovals.set(operationId, approved)
    // a steer that joined a running turn never opens one, so only the newest few are kept
    for (const stale of this.steerApprovals.keys()) {
      if (this.steerApprovals.size <= REMEMBERED_STEERS) {
        break
      }
      this.steerApprovals.delete(stale)
    }
  }

  /** The card's target, only for your approval of a card the avatar's own gate raised on this host. */
  private approvedOwnHold(entry: AvatarLogEntry): string[] {
    const { itemId, answer, approvedAskId } = entry.body
    if (
      entry.kind === 'held' &&
      entry.body.method === AVATAR_HELD_CALL_METHOD &&
      typeof approvedAskId === 'string'
    ) {
      const target = this.deps.ownHolds?.approvedTargetKeyOf(approvedAskId) ?? null
      return target === null ? [] : [target]
    }
    if (
      entry.kind !== 'user-acted' ||
      typeof itemId !== 'string' ||
      typeof answer !== 'object' ||
      answer === null ||
      !('optionId' in answer) ||
      answer.optionId !== 'approve'
    ) {
      return []
    }
    const item = this.deps.inboxItem(itemId)
    if (
      item === null ||
      item.kind !== 'approval' ||
      item.state !== 'resolved' ||
      item.resolution?.by !== 'you' ||
      item.hostId !== AVATAR_LOCAL_HOST_ID ||
      item.source.kind !== 'ask'
    ) {
      return []
    }
    const target = this.deps.ownHolds?.targetKeyOf(item.source.id) ?? null
    return target === null ? [] : [target]
  }

  reset(): void {
    this.turn = null
    this.launchSeedPending = false
  }

  ended(turnId: string): void {
    if (this.turn?.turnId === turnId) {
      this.turn = null
    }
  }

  /** The chat is working or waiting on a prompt: read which turn it is in. */
  onStatus(event: AgentSessionStatusEvent): void {
    const sessionId = this.deps.sessionId()
    const sessions =
      event.type === 'snapshot' ? event.sessions : event.type === 'status' ? [event.session] : []
    const mine = sessions.find((session) => session.sessionId === sessionId)
    if (mine && mine.status !== 'idle' && mine.status !== null) {
      this.track()
    }
  }

  private track(): void {
    if (this.reading) {
      this.reread = true
      return
    }
    this.reading = this.read()
      .catch((error: unknown) =>
        this.deps.warn('the avatar turn could not be read', { error: errorText(error) })
      )
      .finally(() => {
        this.reading = null
        if (this.reread) {
          this.reread = false
          this.track()
        }
      })
  }

  private async read(): Promise<void> {
    const sessionId = this.deps.sessionId()
    const host = this.deps.host()
    if (!sessionId || !host) {
      return
    }
    const page = await readAvatarTail(host, sessionId)
    const running = runningAvatarTurn(page)
    if (!running || this.turn?.turnId === running.turnId) {
      return
    }
    const pendingWakes = { ...this.deps.pendingWakes() }
    const wake = Object.entries(pendingWakes).find(([clientMessageId]) =>
      sendOpenedTurn(running, clientMessageId, page.submissions)
    )
    let context: AvatarTurnContext
    if (wake) {
      delete pendingWakes[wake[0]]
      const batchless = wake[1] === AVATAR_SEED_WAKE_ID || wake[1] === AVATAR_STEER_WAKE_ID
      const steered =
        wake[1] === AVATAR_STEER_WAKE_ID ? this.steerApprovals.get(wake[0]) : undefined
      this.steerApprovals.delete(wake[0])
      context = this.inboxTurn(running.turnId, batchless ? null : wake[1], steered)
    } else if (this.launchSeedPending) {
      this.launchSeedPending = false
      context = this.inboxTurn(running.turnId, null)
    } else {
      const clientMessageId = turnClientMessageId(running, page.submissions)
      if (personSentTurn(page, running, clientMessageId)) {
        context = {
          turnId: running.turnId,
          origin: 'user',
          batchId: null,
          batchTargetKeys: [],
          ...userTurnText(page, running, clientMessageId)
        }
      } else {
        this.deps.warn('a turn neither you nor Quirky started runs with an empty scope', {
          turnId: running.turnId,
          clientMessageId
        })
        context = this.inboxTurn(running.turnId, null)
      }
    }
    this.turn = context
    this.deps.record(
      context.turnId,
      { origin: context.origin, batchId: context.batchId },
      pendingWakes
    )
    if (wake && context.batchId !== null) {
      this.deps.onBatchDelivered?.(this.batches.get(context.batchId) ?? [])
    }
  }

  private inboxTurn(turnId: string, batchId: string | null, steered?: string[]): AvatarTurnContext {
    const approvedTargetKeys = batchId === null ? steered : this.approvals.get(batchId)
    return {
      turnId,
      origin: 'inbox',
      batchId,
      userText: null,
      screenContext: null,
      batchTargetKeys: batchId === null ? [] : this.targetsOf(batchId),
      ...(approvedTargetKeys === undefined ? {} : { approvedTargetKeys })
    }
  }

  private targetsOf(batchId: string): string[] {
    const known = this.batches.get(batchId)
    if (known) {
      return inboxBatchTargetKeys(known)
    }
    const items = this.deps
      .inboxItems(['batched', 'held', 'settled'])
      .filter((item) => item.batchId === batchId)
    return inboxBatchTargetKeys(items)
  }
}
