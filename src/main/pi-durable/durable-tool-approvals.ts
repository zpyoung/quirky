import { createHash } from 'node:crypto'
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
import type { PiDurableSessionStorage } from './durable-session-storage'
import { PiDurableToolReceipts, type PiDurableApprovalWait } from './durable-tool-receipts'

/** An empty `projectKey` disables broker delivery. */
export type PiDurableApprovalNeed = PiDurableApprovalWait & {
  tool: string
  path: string
  bytes: number
}

/** The Needs You broker, narrowed to what a parked write submits, polls and acknowledges. */
export type PiDurableApprovalBroker = {
  submit: (params: OwnerApprovalSubmitParams) => Promise<unknown>
  withdraw: (projectKey: string, correlationId: string) => Promise<unknown>
  changes: (projectKey: string, cursor?: string) => OwnerApprovalChangesResult
  acknowledge: (projectKey: string, deliveryIds: readonly string[]) => number
}

const requestKey = (taskId: string): string => `tool-approval:${taskId}`

/** One question per parked write: task ids count up in each chat, so the chat is part of it. */
export function piDurableApprovalCorrelationId(
  wait: Pick<PiDurableApprovalWait, 'sessionId' | 'taskId' | 'digest'>
): string {
  const write = JSON.stringify([wait.sessionId, wait.taskId, wait.digest])
  return `durable-write-${createHash('sha256').update(write).digest('hex')}`
}

/** What releases up to v2026.1231.0 asked under, still open or answered after an update. */
function earlierCorrelationIdOf(wait: PiDurableApprovalWait): string {
  const task = wait.taskId.replace(/[^A-Za-z0-9:._-]/g, '-')
  return `durable-write-${task}-${wait.digest.slice(0, 16)}`.slice(0, 128)
}

type AnswerSubject = Pick<OwnerApprovalResolution, 'projectKey' | 'correlationId'>

const isAbout = ({ projectKey, correlationId }: AnswerSubject, wait: PiDurableApprovalWait) =>
  projectKey === wait.projectKey &&
  (correlationId === piDurableApprovalCorrelationId(wait) ||
    correlationId === earlierCorrelationIdOf(wait))

/** Whether a chat saved a question that one of these answers is for. */
export function isPiDurableWriteAnswered(
  { directory }: Pick<PiDurableSessionStorage, 'directory'>,
  answers: readonly AnswerSubject[]
): boolean {
  if (answers.length === 0) {
    return false
  }
  const waits = new PiDurableToolReceipts(directory).approvalWaits()
  return waits.some((wait) => !wait.withdrawn && answers.some((answer) => isAbout(answer, wait)))
}

function answersIn(broker: PiDurableApprovalBroker, projectKey: string) {
  const items: OwnerApprovalChangesResult['items'] = []
  let page = broker.changes(projectKey)
  while (page.items.length > 0) {
    items.push(...page.items)
    page = page.cursor ? broker.changes(projectKey, page.cursor) : { items: [], cursor: null }
  }
  return items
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
 * the write's digest, has to be made before the deadline, is consumed exactly once by the
 * executor, and is withdrawn when the chat stops. Either surface can answer first; the other then
 * settles nothing: the broker answer is acknowledged once read, and a chat answer withdraws the
 * broker submission. The broker redelivers its stored answer after a host restart, and the saved
 * question finds it even when the worker was not there to ask again.
 */
export class PiDurableToolApprovals {
  private readonly needs = new Map<string, PiDurableApprovalNeed>()
  private readonly claimed = new Set<string>()
  /** Writes whose decision this process already delivered to the worker. */
  private readonly delivered = new Set<string>()

  constructor(
    private readonly lane: JsonlRpcTimelineLane,
    private readonly receipts: PiDurableToolReceipts,
    private readonly deliver: (need: PiDurableApprovalWait, allow: boolean) => Promise<void>,
    private readonly broker?: PiDurableApprovalBroker,
    private readonly onBrokerFailure?: (error: unknown) => void,
    private readonly onBrokerSettled?: (
      need: PiDurableApprovalWait,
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
      this.submit(this.broker, need).catch((error: unknown) => this.onBrokerFailure?.(error))
    }
  }

  private async submit(
    broker: PiDurableApprovalBroker,
    need: PiDurableApprovalNeed
  ): Promise<void> {
    const { projectKey } = need
    const correlationId = piDurableApprovalCorrelationId(need)
    this.receipts.recordApprovalWait(need)
    this.poll()
    if (this.claimed.has(need.taskId)) {
      return
    }
    await broker.submit({
      operationId: correlationId,
      projectKey,
      correlationId,
      question: `Apply this edit?\nThe agent wants to write ${need.path} (${need.bytes} bytes, digest ${need.digest.slice(0, 12)}). It runs only if you approve this exact edit.`,
      options: [
        { id: 'approve', label: 'Approve this edit' },
        { id: 'reject', label: 'Reject' }
      ]
    })
    await broker.withdraw(projectKey, earlierCorrelationIdOf(need))
    this.poll()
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
    const open = this.receipts.openApprovalWaits().map((wait) => [wait.taskId, wait] as const)
    for (const wait of new Map<string, PiDurableApprovalWait>([...open, ...this.needs]).values()) {
      this.receipts.withdrawApprovals(wait.taskId)
      this.lane.apply([{ type: 'request.withdrawn', request: requestKey(wait.taskId) }])
      this.withdrawBroker(wait)
    }
    this.needs.clear()
  }

  private withdrawBroker(need: PiDurableApprovalWait): void {
    if (!this.broker || !need.projectKey) {
      return
    }
    void this.broker
      .withdraw(need.projectKey, piDurableApprovalCorrelationId(need))
      .catch((error: unknown) => this.onBrokerFailure?.(error))
  }

  /** Reads broker answers for the writes asked about and settles each matching one exactly once. */
  poll(): void {
    const { broker } = this
    if (!broker) {
      return
    }
    for (const projectKey of new Set(
      this.receipts.approvalWaits().map((wait) => wait.projectKey)
    )) {
      try {
        for (const item of answersIn(broker, projectKey)) {
          this.settleFromBroker(broker, item).catch((error: unknown) =>
            this.onBrokerFailure?.(error)
          )
        }
      } catch (error) {
        this.onBrokerFailure?.(error)
      }
    }
  }

  private async settleFromBroker(
    broker: PiDurableApprovalBroker,
    item: OwnerApprovalResolution & { deliveryId?: string }
  ): Promise<void> {
    const { deliveryId } = item
    const need = this.receipts.approvalWaits().find((wait) => isAbout(item, wait))
    if (item.state !== 'answered' || !deliveryId || !need || this.claimed.has(need.taskId)) {
      return
    }
    if (need.withdrawn) {
      broker.acknowledge(need.projectKey, [deliveryId])
      return
    }
    const isInTime = item.resolvedAt < need.expiresAt
    this.claimed.add(need.taskId)
    try {
      const recorded = this.receipts.approval(need.taskId, need.digest)
      const allow = recorded ? recorded.allow : item.optionId === 'approve' && isInTime
      if (!recorded) {
        this.receipts.recordApproval(
          need.taskId,
          need.digest,
          allow,
          need.expiresAt,
          need.scopeKey,
          item.resolvedAt
        )
      }
      const key = `${need.taskId}::${need.digest}`
      if (!this.delivered.has(key)) {
        await this.deliver(need, allow)
        this.delivered.add(key)
      }
      this.needs.delete(need.taskId)
      if (!recorded && isInTime) {
        this.onBrokerSettled?.(need, allow, item.actor)
      }
      this.lane.apply([{ type: 'request.withdrawn', request: requestKey(need.taskId) }])
      broker.acknowledge(need.projectKey, [deliveryId])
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
    if (record.expiresAt <= (record.decidedAt ?? Date.now())) {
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
    // An answer from elsewhere that crossed this one still has to be confirmed.
    this.poll()
    return true
  }
}
