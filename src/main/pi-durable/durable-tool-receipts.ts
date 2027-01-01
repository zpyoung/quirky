import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { EffectIdentity, EffectState } from '../../packages/plugin-sdk/effect-receipts'

export type PiDurableToolEffectMeta = {
  path: string
  preimageDigest: string | null
  postimageDigest: string
}

export type PiDurableToolEffect = {
  identity: EffectIdentity
  state: EffectState
  meta: PiDurableToolEffectMeta
  postimageDigest?: string
  failure?: string
}

type ReceiptRow =
  | { row: 'intent'; identity: EffectIdentity; meta: PiDurableToolEffectMeta }
  | { row: 'applied'; operationId: string; postimageDigest: string }
  | { row: 'failed'; operationId: string; reason: string }
  | {
      row: 'approval'
      taskId: string
      digest: string
      allow: boolean
      expiresAt: number
      consumed?: boolean
      scopeKey?: string
      /** When the person decided; absent from rows of older releases. */
      decidedAt?: number
    }
  | ({ row: 'approval-wait' } & PiDurableApprovalWait)
  | { row: 'approval-consumed'; taskId: string; digest: string }
  | { row: 'approval-withdrawn'; taskId: string }
  | { row: 'correction-reserved'; requestKey: string; operationId: string }
  | { row: 'correction-settled'; requestKey: string; operationId: string; state: string }
  | { row: 'verification-wait'; requestKey: string; revisionDigest: string | null }
  | { row: 'verification-wait-cleared'; requestKey: string }
  | { row: 'child-root'; parentTaskId: string; rootId: string }

/** One parent task's persisted ledger root, so a cold start rehydrates its children. */
export type PiDurableChildRoot = { parentTaskId: string; rootId: string }

/** A write a person was asked about, as an answer from outside the chat finds it again. */
export type PiDurableApprovalWait = {
  sessionId: string
  taskId: string
  digest: string
  expiresAt: number
  scopeKey: string
  projectKey: string
}

type SavedApprovalWait = PiDurableApprovalWait & { withdrawn?: true }

export type PiDurableToolApprovalRecord = {
  taskId: string
  digest: string
  allow: boolean
  expiresAt: number
  decidedAt: number | null
  consumed: boolean
  withdrawn: boolean
  scopeKey: string
}

/**
 * The host's receipt for every scoped write, beside the session it belongs to. An intent is
 * saved and synced before the effect, its outcome after, so a crash between the two leaves an
 * open intent that reconciliation can prove or hold — never a silent repeat. Approvals a person
 * gave are rows too, so consuming one survives the host restarting.
 */
export class PiDurableToolReceipts {
  private readonly effects = new Map()
  private readonly approvals = new Map()
  private readonly waits = new Map<string, SavedApprovalWait>()
  private readonly correctionReservations = new Map()
  private readonly correctionSettlements = new Map()
  private readonly verificationWaits = new Map()
  private readonly childRootsByParent = new Map()

  constructor(private readonly directory: string) {
    this.load()
  }

  private get file(): string {
    return join(this.directory, 'tool-effects.jsonl')
  }

  private load(): void {
    if (!existsSync(this.file)) {
      return
    }
    for (const line of readFileSync(this.file, 'utf8').split('\n')) {
      if (!line.trim()) {
        continue
      }
      try {
        this.apply(JSON.parse(line) as ReceiptRow)
      } catch {
        // A crash mid-append can leave one torn last line; it proves nothing either way.
      }
    }
  }

  private apply(row: ReceiptRow): void {
    if (row.row === 'intent') {
      this.effects.set(row.identity.operationId, {
        identity: row.identity,
        state: 'executing',
        meta: row.meta
      })
    } else if (row.row === 'applied') {
      const effect = this.effects.get(row.operationId)
      if (effect) {
        effect.state = 'succeeded'
        effect.postimageDigest = row.postimageDigest
      }
    } else if (row.row === 'failed') {
      const effect = this.effects.get(row.operationId)
      if (effect && effect.state === 'executing') {
        effect.state = 'failed'
        effect.failure = row.reason
      }
    } else if (row.row === 'approval') {
      this.approvals.set(`${row.taskId}::${row.digest}`, {
        taskId: row.taskId,
        digest: row.digest,
        allow: row.allow,
        expiresAt: row.expiresAt,
        decidedAt: row.decidedAt ?? null,
        consumed: row.consumed ?? false,
        withdrawn: false,
        scopeKey: row.scopeKey ?? ''
      })
    } else if (row.row === 'approval-wait') {
      this.waits.set(row.taskId, row)
    } else if (row.row === 'approval-consumed') {
      const record = this.approvals.get(`${row.taskId}::${row.digest}`)
      if (record) {
        record.consumed = true
      }
    } else if (row.row === 'approval-withdrawn') {
      for (const record of this.approvals.values()) {
        if (record.taskId === row.taskId && !record.consumed) {
          record.withdrawn = true
        }
      }
      const wait = this.waits.get(row.taskId)
      if (wait) {
        this.waits.set(row.taskId, { ...wait, withdrawn: true })
      }
    } else if (row.row === 'correction-reserved') {
      this.correctionReservations.set(row.requestKey, row.operationId)
    } else if (row.row === 'correction-settled') {
      this.correctionSettlements.set(row.requestKey, row.state)
    } else if (row.row === 'verification-wait') {
      this.verificationWaits.set(row.requestKey, row.revisionDigest)
    } else if (row.row === 'verification-wait-cleared') {
      this.verificationWaits.delete(row.requestKey)
    } else if (row.row === 'child-root') {
      this.childRootsByParent.set(row.parentTaskId, row.rootId)
    }
  }

  private append(row: ReceiptRow): void {
    // A crash can leave a torn last line, so each row starts a fresh one.
    appendFileSync(this.file, `\n${JSON.stringify(row)}\n`, { flush: true })
    this.apply(row)
  }

  stored(operationId: string): PiDurableToolEffect | null {
    return this.effects.get(operationId) ?? null
  }

  byTask(taskId: string): PiDurableToolEffect[] {
    return [...this.effects.values()].filter((effect) => effect.identity.taskId === taskId)
  }

  recordIntent(identity: EffectIdentity, meta: PiDurableToolEffectMeta): void {
    this.append({ row: 'intent', identity, meta })
  }

  recordApplied(operationId: string, postimageDigest: string): void {
    this.append({ row: 'applied', operationId, postimageDigest })
  }

  recordFailed(operationId: string, reason: string): void {
    this.append({ row: 'failed', operationId, reason })
  }

  approval(taskId: string, digest: string): PiDurableToolApprovalRecord | null {
    return this.approvals.get(`${taskId}::${digest}`) ?? null
  }

  recordApproval(
    taskId: string,
    digest: string,
    allow: boolean,
    expiresAt: number,
    scopeKey: string,
    decidedAt = Date.now()
  ): void {
    this.append({ row: 'approval', taskId, digest, allow, expiresAt, scopeKey, decidedAt })
  }

  /** Kept once it is answered, so an answer delivered again is still recognised. */
  recordApprovalWait(wait: PiDurableApprovalWait): void {
    const { sessionId, taskId, digest, expiresAt, scopeKey, projectKey } = wait
    const row = {
      row: 'approval-wait',
      sessionId,
      taskId,
      digest,
      expiresAt,
      scopeKey,
      projectKey
    } as const
    if (!isDeepStrictEqual(this.waits.get(taskId), row)) {
      this.append(row)
    }
  }

  approvalWaits(): SavedApprovalWait[] {
    return [...this.waits.values()]
  }

  /** The questions whose write neither ran nor was stopped. */
  openApprovalWaits(): SavedApprovalWait[] {
    return this.approvalWaits().filter(
      ({ taskId, digest, withdrawn }) => !withdrawn && !this.approval(taskId, digest)?.consumed
    )
  }

  consumeApproval(taskId: string, digest: string): void {
    this.append({ row: 'approval-consumed', taskId, digest })
  }

  withdrawApprovals(taskId: string): void {
    this.append({ row: 'approval-withdrawn', taskId })
  }

  /** Whether a correction was ever reserved for this request; reserved means never again. */
  correctionReservation(requestKey: string): string | null {
    return this.correctionReservations.get(requestKey) ?? null
  }

  recordCorrectionReservation(requestKey: string, operationId: string): void {
    this.append({ row: 'correction-reserved', requestKey, operationId })
  }

  /** Reservations no settlement was recorded for, across restarts included. */
  openCorrectionReservations(): { requestKey: string; operationId: string }[] {
    return [...this.correctionReservations.entries()]
      .filter(([requestKey]) => !this.correctionSettlements.has(requestKey))
      .map(([requestKey, operationId]) => ({ requestKey, operationId }))
  }

  correctionSettlement(requestKey: string): string | null {
    return this.correctionSettlements.get(requestKey) ?? null
  }

  recordCorrectionSettlement(requestKey: string, operationId: string, state: string): void {
    if (!this.correctionSettlements.has(requestKey)) {
      this.append({ row: 'correction-settled', requestKey, operationId, state })
    }
  }

  /** The durable identity of a parked verification: request plus the revision it waits on. */
  recordVerificationWait(requestKey: string, revisionDigest: string | null): void {
    if (
      !this.verificationWaits.has(requestKey) ||
      this.verificationWaits.get(requestKey) !== revisionDigest
    ) {
      this.append({ row: 'verification-wait', requestKey, revisionDigest })
    }
  }

  clearVerificationWait(requestKey: string): void {
    if (this.verificationWaits.has(requestKey)) {
      this.append({ row: 'verification-wait-cleared', requestKey })
    }
  }

  recordChildRoot(parentTaskId: string, rootId: string): void {
    if (this.childRootsByParent.get(parentTaskId) !== rootId) {
      this.append({ row: 'child-root', parentTaskId, rootId })
    }
  }

  childRoots(): PiDurableChildRoot[] {
    return [...this.childRootsByParent.entries()].map(([parentTaskId, rootId]) => ({
      parentTaskId,
      rootId
    }))
  }

  openVerificationWaits(): { requestKey: string; revisionDigest: string | null }[] {
    return [...this.verificationWaits.entries()].map(([requestKey, revisionDigest]) => ({
      requestKey,
      revisionDigest
    }))
  }
}
