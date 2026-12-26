import type { Context } from '@quirky/plugin-sdk'

type Submit = Parameters<Context['ownerApprovals']['submit']>[0]
type Resolution = Awaited<ReturnType<Context['ownerApprovals']['changes']>>['items'][number]
type Question = { correlationId: string; projectKey: string; resolved: boolean }

/**
 * Keeps the host broker's rules: one in-memory epoch, repeats dropped by operation id then by
 * correlation id even once resolved, and the newest 500 resolutions retained. Acknowledged
 * answers leave the list.
 */
export class OwnerApprovalBrokerFake {
  /** Every question put in front of the owner, across restarts. */
  readonly shown: string[] = []
  revoked = false
  private epoch = 1
  private seq = 0
  private byCorrelation = new Map<string, Question>()
  private byOperation = new Map<string, Question>()
  private resolutions: { seq: number; item: Resolution }[] = []

  restart(): void {
    this.epoch += 1
    this.seq = 0
    this.byCorrelation = new Map()
    this.byOperation = new Map()
    this.resolutions = []
  }

  private admit(): void {
    if (this.revoked) {
      throw new Error('scope_denied')
    }
  }

  submit = async (input: Submit) => {
    this.admit()
    const { projectKey, correlationId } = input
    const held =
      this.byOperation.get(`${projectKey}::${input.operationId}`) ??
      this.byCorrelation.get(`${projectKey}::${correlationId}`)
    if (held) {
      return {
        status: 'already_submitted' as const,
        approvalId: `oa:${held.correlationId}`,
        correlationId: held.correlationId
      }
    }
    const question = { projectKey, correlationId, resolved: false }
    this.byOperation.set(`${projectKey}::${input.operationId}`, question)
    this.byCorrelation.set(`${projectKey}::${correlationId}`, question)
    this.shown.push(correlationId)
    return { status: 'pending' as const, approvalId: `oa:${correlationId}`, correlationId }
  }

  withdraw = async (input: { projectKey: string; correlationId: string }) => {
    this.admit()
    const question = this.byCorrelation.get(`${input.projectKey}::${input.correlationId}`)
    if (!question || question.resolved) {
      return { withdrawn: false }
    }
    this.append(question, 'withdrawn', null)
    return { withdrawn: true }
  }

  changes = async (input: {
    projectKey: string
    cursor?: string
    limit?: number
    acknowledges?: true
  }) => {
    this.admit()
    const [epoch, seq] = (input.cursor ?? '').split('.')
    const current = epoch === String(this.epoch)
    const items = this.resolutions
      .filter(
        (entry) =>
          entry.item.projectKey === input.projectKey && entry.seq > (current ? Number(seq) || 0 : 0)
      )
      .slice(0, input.limit ?? 50)
      .map(({ item }) =>
        input.acknowledges && item.state === 'answered'
          ? { ...item, deliveryId: `oad_${item.cursor}` }
          : item
      )
    return {
      items,
      cursor: items.at(-1)?.cursor ?? (current ? (input.cursor ?? null) : null)
    }
  }

  /** Deliveries confirmed so far, in order. */
  readonly acknowledged: string[] = []

  acknowledge = async (input: { projectKey: string; deliveryIds: string[] }) => {
    this.admit()
    const before = this.resolutions.length
    this.resolutions = this.resolutions.filter(({ item }) => {
      const matches =
        item.projectKey === input.projectKey && input.deliveryIds.includes(`oad_${item.cursor}`)
      if (matches) {
        this.acknowledged.push(`oad_${item.cursor}`)
      }
      return !matches
    })
    return { acknowledged: before - this.resolutions.length }
  }

  answer(
    projectKey: string,
    correlationId: string,
    optionId: string | null = null,
    actor = 'owner'
  ): void {
    const question = this.byCorrelation.get(`${projectKey}::${correlationId}`)
    if (!question || question.resolved) {
      throw new Error(`No open question ${correlationId}`)
    }
    this.append(question, 'answered', optionId, actor)
  }

  private append(
    question: Question,
    state: Resolution['state'],
    optionId: string | null,
    actor = 'plugin'
  ): void {
    question.resolved = true
    this.seq += 1
    this.resolutions.push({
      seq: this.seq,
      item: {
        cursor: `${this.epoch}.${this.seq}`,
        approvalId: `oa:${question.correlationId}`,
        correlationId: question.correlationId,
        projectKey: question.projectKey,
        state,
        optionId,
        text: state === 'answered' ? 'Carry on.' : null,
        actor,
        resolvedAt: Date.now()
      }
    })
    this.resolutions = this.resolutions.slice(-500)
  }
}
