import type { OwnerApprovalResolution, OwnerApprovalsContext } from '@quirky/plugin-sdk'

type Question = { projectKey: string; question: string; floor?: string }

/** Stands in for Needs you. As on the host, a question is put once and its answer is remembered. */
export function ownerInbox() {
  const state = {
    /** False on a headless host, which has nobody to ask. */
    available: true,
    open: new Map<string, Question>(),
    /** Correlation IDs of the answers that Needs you shows as waiting to be picked up. */
    unconfirmed: new Set<string>(),
    asked: 0
  }
  let resolutions: OwnerApprovalResolution[] = []
  const place = ({ cursor }: OwnerApprovalResolution) => Number(cursor.split('.')[1])
  let last = 0

  function settle(correlationId: string, optionId: string | null): void {
    const question = state.open.get(correlationId)
    if (!question) {
      return
    }
    state.open.delete(correlationId)
    if (optionId !== null) {
      state.unconfirmed.add(correlationId)
    }
    last += 1
    resolutions.push({
      cursor: `e.${last}`,
      approvalId: `oa_${correlationId.slice(-16)}`,
      correlationId,
      projectKey: question.projectKey,
      state: optionId === null ? 'withdrawn' : 'answered',
      optionId,
      text: null,
      actor: 'owner',
      resolvedAt: 0
    })
  }

  const ownerApprovals: OwnerApprovalsContext = {
    async submit({ projectKey, correlationId, question, floor }) {
      if (!state.available) {
        throw new Error('owner_approvals_unavailable')
      }
      const known =
        state.open.has(correlationId) ||
        resolutions.some((one) => one.correlationId === correlationId)
      if (!known) {
        state.open.set(correlationId, { projectKey, question, floor })
        state.asked += 1
      }
      return {
        status: known ? 'already_submitted' : 'pending',
        approvalId: `oa_${correlationId.slice(-16)}`,
        correlationId
      }
    },
    async withdraw({ correlationId }) {
      const withdrawn = state.open.has(correlationId)
      settle(correlationId, null)
      return { withdrawn }
    },
    async changes({ projectKey, cursor, limit = 50, acknowledges }) {
      const from = Number(cursor?.split('.')[1] ?? 0)
      const own = resolutions.filter((one) => one.projectKey === projectKey)
      if (!acknowledges) {
        own
          .filter((one) => place(one) <= from)
          .forEach(({ correlationId }) => state.unconfirmed.delete(correlationId))
      }
      const items = own
        .filter((one) => place(one) > from)
        .slice(0, limit)
        .map((one) => (acknowledges ? { ...one, deliveryId: one.correlationId } : one))
      return { items, cursor: items.at(-1)?.cursor ?? cursor ?? null }
    },
    async acknowledge({ deliveryIds }) {
      deliveryIds.forEach((id) => state.unconfirmed.delete(id))
      resolutions = resolutions.filter(({ correlationId }) => !deliveryIds.includes(correlationId))
      return { acknowledged: deliveryIds.length }
    }
  }

  return {
    state,
    ownerApprovals,
    answer(optionId: 'approve' | 'reject') {
      for (const correlationId of state.open.keys()) {
        settle(correlationId, optionId)
      }
    },
    /** The host keeps questions and answers in memory only. */
    restart() {
      state.open.clear()
      resolutions = []
    }
  }
}
