import { randomUUID } from 'node:crypto'
import {
  DECISION_BATCH_WINDOW_MS,
  type Decision
} from '../../shared/fork-workstreams/workstream-decision-types'
import { decisionsInBatch } from '../../shared/fork-workstreams/workstream-decision-rules'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { DecisionAskDeps, OpenAsk } from './workstream-decision-asks'
import { findDecision, oneLine, presentedQuestion } from './workstream-decision-records'

function withNote(body: string, note: string | null): string {
  return note === null ? body : `${body}\n${note}`
}

type OpenBatch = { batchId: string; openedAt: number; cancel: () => void }

export type DecisionBatchDeps = Pick<
  DecisionAskDeps,
  'workstreams' | 'notify' | 'paneKeyFor' | 'now' | 'setTimer'
>

export function batchNotificationId(workstreamId: string, batchId: string): string {
  return `workstream-decisions:${workstreamId}:${batchId}`
}

/** The notification window of each workstream: asks on the liaison pane join the open batch, which one notice announces. */
export class DecisionBatches {
  private readonly batches = new Map<string, OpenBatch>()

  constructor(private readonly deps: DecisionBatchDeps) {}

  join(workstreamId: string): string {
    return (this.batches.get(workstreamId) ?? this.open(workstreamId, `batch_${randomUUID()}`))
      .batchId
  }

  /**
   * Opens the batch `batchId` for the workstream so `send` can deliver it now. Only the
   * present-avatar path calls this, right before `send`; it never replaces a batch already open.
   */
  openById(workstreamId: string, batchId: string): boolean {
    if (this.batches.has(workstreamId)) {
      return false
    }
    this.open(workstreamId, batchId)
    return true
  }

  openBatchId(workstreamId: string): string | null {
    return this.batches.get(workstreamId)?.batchId ?? null
  }

  /** Closes the open batch, or only the one named, without sending it. */
  drop(workstreamId: string, batchId?: string): void {
    const open = this.batches.get(workstreamId)
    if (open && (batchId === undefined || open.batchId === batchId)) {
      open.cancel()
      this.batches.delete(workstreamId)
    }
  }

  stop(): void {
    for (const batch of this.batches.values()) {
      batch.cancel()
    }
    this.batches.clear()
  }

  /** Reopens the window of a restored decision whose batch was never sent. */
  adoptUnsent(owner: OpenAsk): void {
    try {
      const decision = findDecision(
        this.deps.workstreams.get(owner.workstreamId).workstream,
        owner.decisionId
      )
      if (
        decision.batchId !== null &&
        decision.sentAt === null &&
        !this.batches.has(owner.workstreamId)
      ) {
        this.open(owner.workstreamId, decision.batchId)
      }
    } catch (error) {
      console.warn('[workstreams] could not adopt a decision batch', owner.workstreamId, error)
    }
  }

  /** Sends an open batch; false when it wasn't open or its decisions couldn't be stamped as sent. */
  async send(workstreamId: string, batchId: string, note: string | null = null): Promise<boolean> {
    if (this.batches.get(workstreamId)?.batchId !== batchId) {
      return false
    }
    this.drop(workstreamId)
    const stamped: Decision[] = []
    let updated: Workstream
    try {
      updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
        for (const decision of decisionsInBatch(draft, batchId)) {
          if (decision.state === 'waiting-on-you' && decision.sentAt === null) {
            decision.sentAt = new Date(this.deps.now()).toISOString()
            stamped.push(decision)
          }
        }
      })
    } catch (error) {
      console.warn('[workstreams] could not send a decision batch', workstreamId, error)
      return false
    }
    if (stamped.length === 0) {
      return true
    }
    this.deps.notify({
      notificationId: batchNotificationId(workstreamId, batchId),
      title: stamped.length === 1 ? '1 decision needs you' : `${stamped.length} decisions need you`,
      body: withNote(
        oneLine(stamped.map((decision) => presentedQuestion(decision)).join(' · '), 240),
        note
      ),
      worktreeId: updated.home.workspaceKey,
      paneKey:
        this.deps.paneKeyFor(updated, 'liaison') ??
        this.deps.paneKeyFor(updated, 'orchestrator') ??
        '',
      workstream: { workstreamId, hostId: updated.home.hostId }
    })
    return true
  }

  private open(workstreamId: string, batchId: string): OpenBatch {
    const batch: OpenBatch = {
      batchId,
      openedAt: this.deps.now(),
      cancel: this.deps.setTimer(() => {
        void this.send(workstreamId, batchId)
      }, DECISION_BATCH_WINDOW_MS)
    }
    this.batches.set(workstreamId, batch)
    return batch
  }
}
