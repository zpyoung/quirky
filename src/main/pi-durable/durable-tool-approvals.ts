import type { AgentSessionPromptResponse } from '../../shared/agent-session-question-answer'
import type {
  OwnerApprovalChangesResult,
  OwnerApprovalResolution,
  OwnerApprovalSubmitParams
} from '../../shared/plugins/owner-approvals'
import type { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import { AgentSessionPromptAnswerRejectedError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { ProviderTimelineRequestBody } from '../native-chat/agent-session-timeline/provider-timeline-event'
import { PiDurableToolRefusal } from './durable-tool-scope'
import type { PiDurableToolReceipts } from './durable-tool-receipts'

export type PiDurableApprovalNeed = {
  taskId: string
  tool: string
  path: string
  digest: string
  bytes: number
  expiresAt: number
  scopeKey: string
  /** The project grant key the broker submission binds to; empty disables broker delivery. */
  projectKey: string
}

/** The Needs You broker, narrowed to what a parked write submits, polls and acknowledges. */
export type PiDurableApprovalBroker = {
  submit: (params: OwnerApprovalSubmitParams) => Promise<unknown>
  withdraw: (projectKey: string, correlationId: string) => Promise<unknown>
  changes: (projectKey: string) => OwnerApprovalChangesResult
  acknowledge: (projectKey: string, deliveryIds: readonly string[]) => number
}

const requestKey = (taskId: string): string => `tool-approval:${taskId}`

/** One correlation per parked write: task and argument digest, token-safe for the broker. */
function correlationIdOf(need: PiDurableApprovalNeed): string {
  const task = need.taskId.replace(/[^A-Za-z0-9:._-]/g, '-')
  return `durable-write-${task}-${need.digest.slice(0, 16)}`.slice(0, 128)
}

function card(need: PiDurableApprovalNeed): ProviderTimelineRequestBody {
  return {
    kind: 'approval',
    title: 'Apply this edit?',
    detail: `The agent wants to write ${need.path} (${need.bytes} bytes). It runs only if you approve this exact edit; nothing else you approved before applies to it.`,
    options: [
      { id: 'approve', label: 'Approve this edit', intent: 'allow_once' },
      { id: 'reject', label: 'Reject', intent: 'reject_once' }
    ],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}

/**
 * The person's decision for one scoped write, asked on the chat timeline and through the Needs
 * You broker. A decision is recorded in the receipt store before the worker is told, binds to
 * the write's digest, expires, is consumed exactly once by the executor, and is withdrawn when
 * the chat stops. Either surface can answer first; the other then settles nothing: the broker
 * answer is acknowledged once read, and a chat answer withdraws the broker submission. After a
 * host restart the worker asks again, the broker redelivers its stored answer, and this class
 * delivers the recorded decision without asking the person twice.
 */
export class PiDurableToolApprovals {
  private readonly needs = new Map<string, PiDurableApprovalNeed>()
  private readonly claimed = new Set<string>()
  /** Writes whose decision this process already delivered to the worker. */
  private readonly delivered = new Set<string>()

  constructor(
    private readonly lane: JsonlRpcTimelineLane,
    private readonly receipts: PiDurableToolReceipts,
    private readonly deliver: (need: PiDurableApprovalNeed, allow: boolean) => Promise<void>,
    private readonly broker?: PiDurableApprovalBroker,
    private readonly onBrokerFailure?: (error: unknown) => void,
    private readonly onBrokerSettled?: (
      need: PiDurableApprovalNeed,
      allow: boolean,
      actor: string | null
    ) => void
  ) {}

  /** Opens the card for a parked write; asking again for the same write keeps the one card. */
  need(need: PiDurableApprovalNeed): void {
    const existing = this.needs.get(need.taskId)
    if (existing && existing.digest === need.digest) {
      this.poll()
      return
    }
    this.needs.set(need.taskId, need)
    this.lane.apply([{ type: 'request.open', request: requestKey(need.taskId), body: card(need) }])
    if (this.broker && need.projectKey) {
      void this.broker
        .submit({
          operationId: correlationIdOf(need),
          projectKey: need.projectKey,
          correlationId: correlationIdOf(need),
          question: `Apply this edit?\nThe agent wants to write ${need.path} (${need.bytes} bytes, digest ${need.digest.slice(0, 12)}). It runs only if you approve this exact edit.`,
          options: [
            { id: 'approve', label: 'Approve this edit' },
            { id: 'reject', label: 'Reject' }
          ]
        })
        .then(() => this.poll())
        .catch((error: unknown) => this.onBrokerFailure?.(error))
    }
  }

  /** Re-asks about parked writes whose card was dismissed, as the edit cards do. */
  ask(): void {
    for (const need of this.needs.values()) {
      if (!this.claimed.has(need.taskId)) {
        this.lane.apply([
          { type: 'request.open', request: requestKey(need.taskId), body: card(need) }
        ])
      }
    }
    this.poll()
  }

  withdrawAll(): void {
    for (const need of this.needs.values()) {
      this.receipts.withdrawApprovals(need.taskId)
      this.lane.apply([{ type: 'request.withdrawn', request: requestKey(need.taskId) }])
      this.withdrawBroker(need)
    }
    this.needs.clear()
  }

  private withdrawBroker(need: PiDurableApprovalNeed): void {
    if (!this.broker || !need.projectKey) {
      return
    }
    void this.broker
      .withdraw(need.projectKey, correlationIdOf(need))
      .catch((error: unknown) => this.onBrokerFailure?.(error))
  }

  /** Reads broker answers for parked writes and settles each matching one exactly once. */
  private poll(): void {
    if (!this.broker) {
      return
    }
    const projectKeys = new Set([...this.needs.values()].map((need) => need.projectKey))
    for (const projectKey of projectKeys) {
      if (!projectKey) {
        continue
      }
      let changes: OwnerApprovalChangesResult
      try {
        changes = this.broker.changes(projectKey)
      } catch (error) {
        this.onBrokerFailure?.(error)
        continue
      }
      for (const item of changes.items) {
        void this.settleFromBroker(item).catch((error: unknown) => this.onBrokerFailure?.(error))
      }
    }
  }

  private async settleFromBroker(
    item: OwnerApprovalResolution & { deliveryId?: string }
  ): Promise<void> {
    if (!this.broker || item.state !== 'answered') {
      return
    }
    const need = [...this.needs.values()].find(
      (candidate) => correlationIdOf(candidate) === item.correlationId
    )
    if (!need || this.claimed.has(need.taskId)) {
      return
    }
    const allow = item.optionId === 'approve' && need.expiresAt > Date.now()
    this.claimed.add(need.taskId)
    try {
      const recorded = this.receipts.approval(need.taskId, need.digest)
      if (!recorded) {
        this.receipts.recordApproval(need.taskId, need.digest, allow, need.expiresAt, need.scopeKey)
      }
      const effective = recorded ? recorded.allow : allow
      const key = `${need.taskId}::${need.digest}`
      if (!this.delivered.has(key)) {
        await this.deliver(need, effective)
        this.delivered.add(key)
      }
      this.needs.delete(need.taskId)
      this.onBrokerSettled?.(need, effective, item.actor)
      this.lane.apply([{ type: 'request.withdrawn', request: requestKey(need.taskId) }])
      if (item.deliveryId) {
        this.broker.acknowledge(need.projectKey, [item.deliveryId])
      }
    } finally {
      this.claimed.delete(need.taskId)
    }
  }

  /** Consumes the decision bound to this write digest. Throws unless the person approved it. */
  consume(taskId: string, digest: string, scopeKey: string): void {
    const record = this.receipts.approval(taskId, digest)
    if (!record) {
      throw new PiDurableToolRefusal(
        'approval-required',
        'This edit has no owner approval, so it did not run.'
      )
    }
    if (record.scopeKey !== scopeKey) {
      throw new PiDurableToolRefusal(
        'approval-required',
        'This approval was given for another workspace or grant, so no edit ran.'
      )
    }
    if (record.withdrawn) {
      throw new PiDurableToolRefusal('stopped', 'This chat was stopped, so the edit did not run.')
    }
    if (record.consumed) {
      throw new PiDurableToolRefusal(
        'approval-consumed',
        'This approval was already used, so the edit did not run again.'
      )
    }
    if (record.expiresAt <= Date.now()) {
      throw new PiDurableToolRefusal('approval-expired', 'This approval expired, so no edit ran.')
    }
    if (!record.allow) {
      throw new PiDurableToolRefusal('approval-denied', 'The owner refused this edit.')
    }
    this.receipts.consumeApproval(taskId, digest)
    this.needs.delete(taskId)
  }

  async respond(
    itemId: string,
    response: AgentSessionPromptResponse | null,
    commit: () => Promise<void>
  ): Promise<boolean> {
    const need = [...this.needs.values()].find((candidate) =>
      this.lane.isRequestRow(itemId, requestKey(candidate.taskId))
    )
    if (!need || this.claimed.has(need.taskId)) {
      return false
    }
    const answer = response?.kind === 'option' ? response.optionId : null
    if (response && answer !== 'approve' && answer !== 'reject') {
      throw new AgentSessionPromptAnswerRejectedError('Approve or reject this edit')
    }
    this.claimed.add(need.taskId)
    try {
      await commit()
      if (answer) {
        this.receipts.recordApproval(
          need.taskId,
          need.digest,
          answer === 'approve',
          need.expiresAt,
          need.scopeKey
        )
        this.needs.delete(need.taskId)
        await this.deliver(need, answer === 'approve')
        this.delivered.add(`${need.taskId}::${need.digest}`)
        this.withdrawBroker(need)
      }
    } finally {
      this.claimed.delete(need.taskId)
    }
    return true
  }
}
