import { formatInboxBatchEnvelope } from '../../shared/avatar/avatar-envelopes'
import type {
  AvatarLogEntry,
  AvatarLogKind,
  AvatarRefreshReason,
  AvatarSessionStatus,
  InboxBatch
} from '../../shared/avatar/avatar-types'
import { createTimeOrderedId } from '../time-ordered-id'
import {
  avatarSessionIdle,
  clearAvatarContext,
  mintAvatarOperationId,
  sendAvatarHostTurn,
  type AvatarHostTurnResult
} from './avatar-host-turns'
import { AVATAR_BATCH_ID_PREFIX } from './avatar-inbox'
import type { AvatarBriefingText, AvatarSessionBriefing } from './avatar-session-briefing'
import {
  AVATAR_SEED_WAKE_ID,
  AVATAR_STEER_WAKE_ID,
  type AvatarSessionHost
} from './avatar-runtime-ports'

export type AvatarHostTurnQueueDeps = {
  status(): AvatarSessionStatus
  canSend(sessionId: string): boolean
  setStatus(status: 'running' | 'refreshing'): void
  pendingWakes(): Record<string, string>
  setPendingWakes(pendingWakes: Record<string, string>): void
  /** The refresh seed, built from Quirky's state when the clear has landed. */
  refreshSeed(): Promise<AvatarBriefingText>
  rules: Pick<AvatarSessionBriefing, 'rulesUpdate' | 'markRulesSeen' | 'forgetRules'>
  /** The batch as it stands at send time, or null when nothing in it is left to send. */
  freshen(batch: InboxBatch): InboxBatch | null
  log(kind: AvatarLogKind, body: Record<string, unknown>): void
  warn(message: string, fields: Record<string, unknown>): void
  now(): number
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The turns the host itself puts into the avatar's chat: inbox batches and the seed after a
 * refresh. Each goes only while the session is running and idle with nothing of yours queued,
 * one per turn boundary, and what the host refuses waits for the next boundary.
 */
export class AvatarHostTurnQueue {
  private readonly wakes: InboxBatch[] = []
  private seedOwed = false
  private refreshOwed: AvatarRefreshReason | null = null

  constructor(private readonly deps: AvatarHostTurnQueueDeps) {}

  enqueue(batch: InboxBatch): void {
    this.wakes.push(batch)
  }

  oweRefresh(reason: AvatarRefreshReason): void {
    if (!this.seedOwed) {
      this.refreshOwed = reason
    }
  }

  owesRefresh(): boolean {
    return this.refreshOwed !== null || this.seedOwed
  }

  /** The avatar went down: its holds deliver directly, so nothing queued here is sent. */
  clear(): void {
    this.wakes.length = 0
    this.seedOwed = false
    this.refreshOwed = null
  }

  async atBoundary(host: AvatarSessionHost, sessionId: string): Promise<void> {
    if (!(await this.refresh(host, sessionId))) {
      await this.flush(host, sessionId)
    }
  }

  /** Clears the context, then seeds it; a refused clear stays owed for the next boundary, never a crash. */
  private async refresh(host: AvatarSessionHost, sessionId: string): Promise<boolean> {
    const reason = this.refreshOwed
    if (reason === null || this.seedOwed || this.deps.status() !== 'running') {
      return false
    }
    if ((await host.isWorking(sessionId)) || !this.deps.canSend(sessionId)) {
      return false
    }
    this.deps.setStatus('refreshing')
    let cleared: AvatarHostTurnResult
    try {
      cleared = await clearAvatarContext(host, sessionId, this.deps.now())
    } catch (error) {
      cleared = { ok: false, reason: errorText(error) }
    }
    if (!cleared.ok) {
      this.deps.setStatus('running')
      this.deps.warn('the avatar refresh was refused; trying again at the next turn boundary', {
        sessionId,
        reason: cleared.reason
      })
      return false
    }
    this.refreshOwed = null
    this.seedOwed = true
    this.deps.rules.forgetRules()
    try {
      await this.sendSeed(host, sessionId)
    } finally {
      this.deps.setStatus('running')
    }
    this.deps.log('refreshed', { sessionId, reason })
    return true
  }

  /** One host turn while idle: an owed refresh seed first, then the oldest batch with anything left in it. */
  async flush(host: AvatarSessionHost, sessionId: string): Promise<void> {
    if (this.deps.status() !== 'running' || (!this.seedOwed && this.wakes.length === 0)) {
      return
    }
    if (!(await avatarSessionIdle(host, sessionId))) {
      return
    }
    this.dropSettledSteers()
    if (this.seedOwed) {
      await this.sendSeed(host, sessionId)
      return
    }
    while (this.wakes.length > 0) {
      const batch = this.deps.freshen(this.wakes[0]!)
      if (batch === null) {
        this.wakes.shift()
        continue
      }
      if (
        await this.sendWithRules(host, sessionId, formatInboxBatchEnvelope(batch), batch.batchId)
      ) {
        this.wakes.shift()
      }
      return
    }
  }

  /**
   * Sends your actions into the running turn at once; false when no turn is running. The send is recorded as a pending wake too,
   * so if the turn ends first and the send opens a new one, that turn still reads as host-started.
   */
  async steerUserActions(
    host: AvatarSessionHost,
    sessionId: string,
    userActions: AvatarLogEntry[]
  ): Promise<boolean> {
    if (!(await host.isWorking(sessionId))) {
      return false
    }
    const text = formatInboxBatchEnvelope({
      batchId: createTimeOrderedId(AVATAR_BATCH_ID_PREFIX, this.deps.now()),
      items: [],
      userActions
    })
    return this.sendWithRules(host, sessionId, text, AVATAR_STEER_WAKE_ID)
  }

  /** Steers the current rules into the running turn when the session hasn't seen them; false when nothing was sent. */
  async steerRulesUpdate(host: AvatarSessionHost, sessionId: string): Promise<boolean> {
    if (this.deps.status() !== 'running' || !(await host.isWorking(sessionId))) {
      return false
    }
    const update = await this.readRulesUpdate()
    if (update === null || !(await this.send(host, sessionId, update.text, AVATAR_STEER_WAKE_ID))) {
      return false
    }
    this.deps.rules.markRulesSeen(update.revision)
    return true
  }

  /** A failed rules read never holds back a wake; the update waits for the next turn. */
  private async readRulesUpdate(): Promise<AvatarBriefingText | null> {
    try {
      return await this.deps.rules.rulesUpdate()
    } catch (error) {
      this.deps.warn('the avatar rules could not be read', { error: errorText(error) })
      return null
    }
  }

  /** Sends a host turn, leading with the current rules when the session hasn't seen them. */
  private async sendWithRules(
    host: AvatarSessionHost,
    sessionId: string,
    text: string,
    wakeId: string
  ): Promise<boolean> {
    const update = await this.readRulesUpdate()
    const sent = await this.send(
      host,
      sessionId,
      update === null ? text : `${update.text}\n\n${text}`,
      wakeId
    )
    if (sent && update !== null) {
      this.deps.rules.markRulesSeen(update.revision)
    }
    return sent
  }

  /** At an idle point a steer either joined a finished turn or opened one already tracked. */
  private dropSettledSteers(): void {
    const pending = this.deps.pendingWakes()
    const kept = Object.fromEntries(
      Object.entries(pending).filter(([, wakeId]) => wakeId !== AVATAR_STEER_WAKE_ID)
    )
    if (Object.keys(kept).length !== Object.keys(pending).length) {
      this.deps.setPendingWakes(kept)
    }
  }

  private async sendSeed(host: AvatarSessionHost, sessionId: string): Promise<void> {
    let seed: AvatarBriefingText
    try {
      seed = await this.deps.refreshSeed()
    } catch (error) {
      this.deps.warn('the avatar refresh seed could not be built', {
        sessionId,
        error: errorText(error)
      })
      return
    }
    if (await this.send(host, sessionId, seed.text, AVATAR_SEED_WAKE_ID)) {
      this.seedOwed = false
      this.deps.rules.markRulesSeen(seed.revision)
    }
  }

  /** Records the send as a pending wake before it goes, so the turn it opens reads as `inbox`. */
  private async send(
    host: AvatarSessionHost,
    sessionId: string,
    text: string,
    wakeId: string
  ): Promise<boolean> {
    if (!this.deps.canSend(sessionId)) {
      return false
    }
    const operationId = mintAvatarOperationId(this.deps.now())
    this.deps.setPendingWakes({ ...this.deps.pendingWakes(), [operationId]: wakeId })
    let result: AvatarHostTurnResult
    try {
      result = await sendAvatarHostTurn(
        host,
        sessionId,
        text,
        operationId,
        wakeId === AVATAR_SEED_WAKE_ID ? 'refresh' : undefined
      )
    } catch (error) {
      result = { ok: false, reason: errorText(error) }
    }
    if (!result.ok) {
      this.deps.warn('the host refused an avatar turn', {
        sessionId,
        wakeId,
        reason: result.reason
      })
      const { [operationId]: _refused, ...rest } = this.deps.pendingWakes()
      this.deps.setPendingWakes(rest)
    }
    return result.ok
  }
}
