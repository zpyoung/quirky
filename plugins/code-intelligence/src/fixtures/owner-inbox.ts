import type { OwnerApprovalResolution, OwnerApprovalsContext } from '@quirky/plugin-sdk'

type Question = { projectKey: string; question: string; floor?: string }

/** Stands in for Needs you. As on the host, a question is put once and its answer is remembered. */
export function ownerInbox() {
  const state = {
    /** False on a headless host, which has nobody to ask. */
    available: true,
    open: new Map<string, Question>(),
    asked: 0
  }
  let resolutions: OwnerApprovalResolution[] = []

  function settle(correlationId: string, optionId: string | null): void {
    const question = state.open.get(correlationId)
    if (!question) {
      return
    }
    state.open.delete(correlationId)
    resolutions.push({
      cursor: `e.${resolutions.length + 1}`,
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
    async changes({ projectKey, cursor, limit = 50 }) {
      const from = Number(cursor?.split('.')[1] ?? 0)
      const items = resolutions
        .slice(from)
        .filter((one) => one.projectKey === projectKey)
        .slice(0, limit)
      return { items, cursor: items.at(-1)?.cursor ?? cursor ?? null }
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
