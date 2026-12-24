import { formatInboxBatchEnvelope } from '../../shared/avatar/avatar-envelopes'
import type {
  AvatarLogEntry,
  AvatarLogKind,
  AvatarQueuedInboxWake,
  AvatarRefreshReason,
  AvatarSessionStatus,
  InboxBatch
} from '../../shared/avatar/avatar-types'
import { createTimeOrderedId } from '../time-ordered-id'
import {
  avatarSessionIdle,
  clearAvatarContext,
  mintAvatarOperationId,
  readAvatarTail,
  sendAvatarHostTurn,
  type AvatarHostTurnResult
} from './avatar-host-turns'
import { AVATAR_BATCH_ID_PREFIX } from './avatar-inbox'
import type { AvatarRulesUpdate, AvatarSessionBriefing } from './avatar-session-briefing'
import {
  AVATAR_SEED_WAKE_ID,
  AVATAR_STEER_WAKE_ID,
  type AvatarSessionHost
} from './avatar-runtime-ports'

export type AvatarHostTurnQueueDeps = {
  status(): AvatarSessionStatus
  setStatus(status: 'running' | 'refreshing'): void
  /** Whether a queued wake may be sent right now; absent allows wakes whenever running. */
  canWake?: () => boolean
  pendingWakes(): Record<string, string>
  setPendingWakes(pendingWakes: Record<string, string>): void
  queuedInboxWakes(): AvatarQueuedInboxWake[]
  setQueuedInboxWakes(wakes: AvatarQueuedInboxWake[]): void
  /** The refresh seed, built from Quirky's state when the clear has landed. */
  refreshSeed(): Promise<string>
  rules: Pick<AvatarSessionBriefing, 'rulesUpdate' | 'markRulesSeen'>
  /** The batch as it stands at send time, or null when nothing in it is left to send. */
  freshen(batch: InboxBatch): InboxBatch | null
  log(kind: AvatarLogKind, body: Record<string, unknown>): void
  /** Told the operation id of a steer of your actions just before it is sent. */
  onSteer?: (operationId: string, userActions: AvatarLogEntry[]) => void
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
  private seedOwed: string | null = null
  private refreshOwed: AvatarRefreshReason | null = null

  constructor(private readonly deps: AvatarHostTurnQueueDeps) {}

  hasQueuedWork(): boolean {
    return (
      this.deps.queuedInboxWakes().length > 0 ||
      this.seedOwed !== null ||
      Object.keys(this.deps.pendingWakes()).length > 0
    )
  }

  /** A wake waiting to be sent or attributed, or a turn the host is running: an engine switch waits. */
  async busy(host: AvatarSessionHost, sessionId: string): Promise<boolean> {
    const working = await host.isWorking(sessionId)
    if (!working) {
      this.dropSettledSteers()
    }
    return this.hasQueuedWork() || working
  }

  enqueue(batch: InboxBatch): void {
    this.deps.setQueuedInboxWakes([...this.deps.queuedInboxWakes(), { batch }])
  }

  oweRefresh(reason: AvatarRefreshReason): void {
    this.refreshOwed = reason
  }

  owesRefresh(): boolean {
    return this.refreshOwed !== null
  }

  /** The avatar went down: its holds deliver directly, so nothing queued here is sent. */
  clear(): void {
    this.deps.setQueuedInboxWakes([])
    this.seedOwed = null
    this.refreshOwed = null
  }

  /** Clears the context, then seeds it; a refused clear stays owed for the next boundary, never a crash. */
  async refresh(host: AvatarSessionHost, sessionId: string): Promise<void> {
    const reason = this.refreshOwed
    if (reason === null || this.deps.status() !== 'running') {
      return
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
      return
    }
    this.refreshOwed = null
    this.seedOwed = await this.deps.refreshSeed()
    await this.sendSeed(host, sessionId)
    this.deps.setStatus('running')
    this.deps.log('refreshed', { sessionId, reason })
  }

  /** One host turn while idle: an owed refresh seed first, then the oldest batch with anything left in it. */
  async flush(host: AvatarSessionHost, sessionId: string): Promise<void> {
    if (
      this.deps.status() !== 'running' ||
      (this.deps.canWake && !this.deps.canWake()) ||
      (this.seedOwed === null && this.deps.queuedInboxWakes().length === 0)
    ) {
      return
    }
    if (!(await avatarSessionIdle(host, sessionId))) {
      return
    }
    this.dropSettledSteers()
    if (this.seedOwed !== null) {
      await this.sendSeed(host, sessionId)
      return
    }
    while (this.deps.queuedInboxWakes().length > 0) {
      const [wake] = this.deps.queuedInboxWakes()
      if (wake === undefined) {
        return
      }
      if (wake.send !== undefined) {
        const operationId = wake.send.operationId
        const journal = await host.conversationJournal?.(sessionId)
        const submission = journal
          ? journal.submission(operationId)
          : (await readAvatarTail(host, sessionId)).submissions.find(
              (row) => row.clientMessageId === operationId
            )
        if (submission?.dispatchState === 'accepted') {
          this.removeWake(wake.batch.batchId)
          continue
        }
        if ((journal && submission == null) || submission?.dispatchState === 'rejected') {
          delete wake.send
          this.saveWake(wake)
          const { [operationId]: _unsent, ...pending } = this.deps.pendingWakes()
          this.deps.setPendingWakes(pending)
        }
      }
      const batch = this.deps.freshen(wake.batch)
      if (batch === null) {
        this.removeWake(wake.batch.batchId)
        continue
      }
      let update: AvatarRulesUpdate | null = null
      if (wake.send === undefined && batch !== null) {
        update = await this.readRulesUpdate()
        const text = formatInboxBatchEnvelope(batch)
        wake.send = {
          operationId: mintAvatarOperationId(this.deps.now()),
          text: update === null ? text : `${update.text}\n\n${text}`
        }
        this.saveWake(wake)
      }
      const send = wake.send
      if (send === undefined) {
        return
      }
      const sent = await this.send(
        host,
        sessionId,
        send.text,
        wake.batch.batchId,
        send.operationId,
        true
      )
      if (sent === true) {
        this.removeWake(wake.batch.batchId)
        if (update !== null) {
          this.deps.rules.markRulesSeen(update.revision)
        }
      } else if (sent === false) {
        delete wake.send
        this.saveWake(wake)
      }
      return
    }
  }

  private saveWake(wake: AvatarQueuedInboxWake): void {
    this.deps.setQueuedInboxWakes(
      this.deps
        .queuedInboxWakes()
        .map((pending) => (pending.batch.batchId === wake.batch.batchId ? wake : pending))
    )
  }

  private removeWake(batchId: string): void {
    this.deps.setQueuedInboxWakes(
      this.deps.queuedInboxWakes().filter((wake) => wake.batch.batchId !== batchId)
    )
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
    const operationId = mintAvatarOperationId(this.deps.now())
    this.deps.onSteer?.(operationId, userActions)
    return this.sendWithRules(host, sessionId, text, AVATAR_STEER_WAKE_ID, operationId)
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
  private async readRulesUpdate(): Promise<AvatarRulesUpdate | null> {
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
    wakeId: string,
    operationId?: string
  ): Promise<boolean> {
    const update = await this.readRulesUpdate()
    const sent = await this.send(
      host,
      sessionId,
      update === null ? text : `${update.text}\n\n${text}`,
      wakeId,
      operationId
    )
    if (sent && update !== null) {
      this.deps.rules.markRulesSeen(update.revision)
    }
    return sent === true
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
    const seed = this.seedOwed
    if (seed !== null && (await this.send(host, sessionId, seed, AVATAR_SEED_WAKE_ID))) {
      this.seedOwed = null
    }
  }

  /** Records the send as a pending wake before it goes, so the turn it opens reads as `inbox`. */
  private async send(
    host: AvatarSessionHost,
    sessionId: string,
    text: string,
    wakeId: string,
    operationId = mintAvatarOperationId(this.deps.now()),
    retainUnknown = false
  ): Promise<boolean | null> {
    this.deps.setPendingWakes({ ...this.deps.pendingWakes(), [operationId]: wakeId })
    let result: AvatarHostTurnResult
    try {
      result = await sendAvatarHostTurn(host, sessionId, text, operationId)
    } catch (error) {
      if (retainUnknown) {
        this.deps.warn('an avatar turn has an unknown send outcome', {
          sessionId,
          wakeId,
          error: errorText(error)
        })
        return null
      }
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
