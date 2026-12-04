import { formatInboxBatchEnvelope } from '../../shared/avatar/avatar-envelopes'
import type {
  AvatarLogKind,
  AvatarRefreshReason,
  AvatarSessionStatus,
  InboxBatch
} from '../../shared/avatar/avatar-types'
import {
  avatarSessionIdle,
  clearAvatarContext,
  mintAvatarOperationId,
  sendAvatarHostTurn,
  type AvatarHostTurnResult
} from './avatar-host-turns'
import { AVATAR_SEED_WAKE_ID, type AvatarSessionHost } from './avatar-runtime-ports'

export type AvatarHostTurnQueueDeps = {
  status(): AvatarSessionStatus
  setStatus(status: 'running' | 'refreshing'): void
  pendingWakes(): Record<string, string>
  setPendingWakes(pendingWakes: Record<string, string>): void
  /** The refresh seed, built from Quirky's state when the clear has landed. */
  refreshSeed(): string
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
  private seedOwed: string | null = null
  private refreshOwed: AvatarRefreshReason | null = null

  constructor(private readonly deps: AvatarHostTurnQueueDeps) {}

  enqueue(batch: InboxBatch): void {
    this.wakes.push(batch)
  }

  oweRefresh(reason: AvatarRefreshReason): void {
    this.refreshOwed = reason
  }

  owesRefresh(): boolean {
    return this.refreshOwed !== null
  }

  /** The avatar went down: its holds deliver directly, so nothing queued here is sent. */
  clear(): void {
    this.wakes.length = 0
    this.seedOwed = null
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
    this.seedOwed = this.deps.refreshSeed()
    await this.sendSeed(host, sessionId)
    this.deps.setStatus('running')
    this.deps.log('refreshed', { sessionId, reason })
  }

  /** One host turn while idle: an owed refresh seed first, then the oldest batch. */
  async flush(host: AvatarSessionHost, sessionId: string): Promise<void> {
    if (this.deps.status() !== 'running' || (this.seedOwed === null && this.wakes.length === 0)) {
      return
    }
    if (!(await avatarSessionIdle(host, sessionId))) {
      return
    }
    if (this.seedOwed !== null) {
      await this.sendSeed(host, sessionId)
      return
    }
    const batch = this.wakes[0]
    if (
      batch &&
      (await this.send(host, sessionId, formatInboxBatchEnvelope(batch), batch.batchId))
    ) {
      this.wakes.shift()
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
    wakeId: string
  ): Promise<boolean> {
    const operationId = mintAvatarOperationId(this.deps.now())
    this.deps.setPendingWakes({ ...this.deps.pendingWakes(), [operationId]: wakeId })
    let result: AvatarHostTurnResult
    try {
      result = await sendAvatarHostTurn(host, sessionId, text, operationId)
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
