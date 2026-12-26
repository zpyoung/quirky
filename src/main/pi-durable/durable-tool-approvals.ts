import type { AgentSessionPromptResponse } from '../../shared/agent-session-question-answer'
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
}

const requestKey = (taskId: string): string => `tool-approval:${taskId}`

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
 * The person's decision for one scoped write, asked on the chat timeline the edit cards use.
 * A decision is recorded in the receipt store before the worker is told, binds to the write's
 * digest, expires, is consumed exactly once by the executor, and is withdrawn when the chat
 * stops. A second answer to the same card is refused.
 */
export class PiDurableToolApprovals {
  private readonly needs = new Map<string, PiDurableApprovalNeed>()
  private readonly claimed = new Set<string>()

  constructor(
    private readonly lane: JsonlRpcTimelineLane,
    private readonly receipts: PiDurableToolReceipts,
    private readonly deliver: (need: PiDurableApprovalNeed, allow: boolean) => Promise<void>
  ) {}

  /** Opens the card for a parked write; asking again for the same write keeps the one card. */
  need(need: PiDurableApprovalNeed): void {
    const existing = this.needs.get(need.taskId)
    if (existing && existing.digest === need.digest) {
      return
    }
    this.needs.set(need.taskId, need)
    this.lane.apply([{ type: 'request.open', request: requestKey(need.taskId), body: card(need) }])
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
  }

  withdrawAll(): void {
    for (const taskId of this.needs.keys()) {
      this.receipts.withdrawApprovals(taskId)
      this.lane.apply([{ type: 'request.withdrawn', request: requestKey(taskId) }])
    }
    this.needs.clear()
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
      }
    } finally {
      this.claimed.delete(need.taskId)
    }
    return true
  }
}
