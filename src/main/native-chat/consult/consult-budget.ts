// How many peers the lead may consult per owner message before Quirky asks the owner. A consult is
// charged to the owner message that was newest when it started, so one finishing after the next
// owner message never charges that message. A failed peer is refunded, unless it ran a
// delegated task and so may have spent; a Retry is free.

import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type {
  AgentJournalQuestionItem,
  AgentJournalRenderItem,
  AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import { readAgentMessageSource } from '../../../shared/agent-session-message-source'
import type { ConsultJournal } from './consult-journal-writer'
import { isHostQuestion, registerHostQuestion } from './host-question-prompts'
import type { PeerTurnHost } from './peer-turn-runner'

/** One peer's share of a consult, as charged; a refund names it back. */
export type ConsultBudgetCharge = {
  leadSessionId: string
  ownerMessageId: string | null
}

type LeadCount = { ownerMessageId: string | null; used: number }

/** The newest message the owner typed into the lead's chat; an agent's message never counts. */
export function newestOwnerMessageId(items: readonly AgentJournalRenderItem[]): string | null {
  const newest = items.findLast(
    (item) =>
      isRootAgentJournalItem(item) &&
      item.body.kind === 'message' &&
      item.body.role === 'user' &&
      readAgentMessageSource(item.body.from) === undefined
  )
  return newest?.itemId ?? null
}

export class ConsultBudget {
  private readonly counts = new Map<string, LeadCount>()

  /** `cap` is read at every charge, so a settings change applies to the next consult. */
  constructor(private readonly cap: () => number) {}

  /** Charges `peers` against the owner message, or charges nothing when the whole call would go
   *  past the cap: a fan-out is allowed or blocked together. */
  tryCharge(
    leadSessionId: string,
    ownerMessageId: string | null,
    peers: number
  ): ConsultBudgetCharge[] | null {
    const count = this.current(leadSessionId, ownerMessageId)
    if (count.used + peers > this.cap()) {
      return null
    }
    return this.charge(leadSessionId, count, peers)
  }

  /** Charges past the cap, for a consult the owner allowed. */
  forceCharge(
    leadSessionId: string,
    ownerMessageId: string | null,
    peers: number
  ): ConsultBudgetCharge[] {
    return this.charge(leadSessionId, this.current(leadSessionId, ownerMessageId), peers)
  }

  /** Gives one peer's share back. A charge against an older owner message has nothing left to
   *  give back to. */
  refund(charge: ConsultBudgetCharge): void {
    const count = this.counts.get(charge.leadSessionId)
    if (count && count.ownerMessageId === charge.ownerMessageId && count.used > 0) {
      count.used -= 1
    }
  }

  limit(): number {
    return this.cap()
  }

  used(leadSessionId: string, ownerMessageId: string | null): number {
    return this.current(leadSessionId, ownerMessageId).used
  }

  forget(leadSessionId: string): void {
    this.counts.delete(leadSessionId)
  }

  private current(leadSessionId: string, ownerMessageId: string | null): LeadCount {
    const count = this.counts.get(leadSessionId)
    if (count && count.ownerMessageId === ownerMessageId) {
      return count
    }
    const fresh = { ownerMessageId, used: 0 }
    this.counts.set(leadSessionId, fresh)
    return fresh
  }

  private charge(leadSessionId: string, count: LeadCount, peers: number): ConsultBudgetCharge[] {
    count.used += peers
    return Array.from({ length: peers }, () => ({
      leadSessionId,
      ownerMessageId: count.ownerMessageId
    }))
  }
}

export const BUDGET_ALLOW_OPTION_ID = 'allow'
export const BUDGET_CONTINUE_WITHOUT_OPTION_ID = 'continue-without'

export type BudgetQuestionAnswer = 'allow' | 'continue-without'

const BUDGET_QUESTION_BRIEF_CHARS = 500

export type BudgetQuestionInput = {
  journal: ConsultJournal
  fence: () => number
  turnScope: AgentJournalTurnScope
  leadSessionId: string
  consultId: string
  leadLabel: string
  /** Peers the lead already consulted for this owner message, and the cap. */
  used: number
  cap: number
  peerNames: readonly string[]
  brief: string
  now: () => number
  /** The lead's journal and turn edges, to hear a Cancel or a Stop. */
  watch: Pick<PeerTurnHost, 'subscribe' | 'subscribeTurnCompletions'>
}

/**
 * Asks the owner whether the lead may consult past the budget, as a standard question in the lead's
 * chat, and resolves with the answer. A dismissed question and a stopped turn both read as
 * Continue without.
 */
const BUDGET_QUESTION_PREFIX = 'consult-budget:'

function budgetQuestionIdentity(consultId: string) {
  return { provider: 'quirky' as const, clientMessageId: `${BUDGET_QUESTION_PREFIX}${consultId}` }
}

/** The lead journal item that asks about a consult past the budget. */
export function budgetQuestionItemId(consultId: string): string {
  return agentJournalItemKey(budgetQuestionIdentity(consultId))
}

/** The consult a lead journal item asks the budget question for; null for any other item. */
export function budgetQuestionConsultId(itemId: string): string | null {
  const identity = parseAgentJournalItemKey(itemId)
  return identity?.provider === 'quirky' &&
    identity.clientMessageId.startsWith(BUDGET_QUESTION_PREFIX)
    ? identity.clientMessageId.slice(BUDGET_QUESTION_PREFIX.length)
    : null
}

/** A question Quirky asked rather than the agent: one an asker waits on, or a budget question whose
 *  consult a restart ended. Its answer never reaches the agent's adapter. */
export function isHostOwnedQuestion(sessionId: string, itemId: string): boolean {
  return isHostQuestion(sessionId, itemId) || budgetQuestionConsultId(itemId) !== null
}

export async function askToExceedBudget(input: BudgetQuestionInput): Promise<BudgetQuestionAnswer> {
  const identity = budgetQuestionIdentity(input.consultId)
  const itemId = agentJournalItemKey(identity)
  const names = input.peerNames.join(', ')
  const question: AgentJournalQuestionItem = {
    kind: 'question',
    question: `${input.leadLabel} wants to consult again: ${names}. ${input.leadLabel} has used ${input.used} of ${input.cap} consults for this message. "${input.brief.slice(0, BUDGET_QUESTION_BRIEF_CHARS)}"`,
    options: [
      {
        id: BUDGET_ALLOW_OPTION_ID,
        label: input.peerNames.length > 1 ? 'Allow all' : 'Allow once'
      },
      { id: BUDGET_CONTINUE_WITHOUT_OPTION_ID, label: 'Continue without' }
    ],
    resolution: {
      state: 'pending',
      selectedOptionId: null,
      resolvedBy: null,
      resolvedAt: null
    }
  }
  let settle: (answer: BudgetQuestionAnswer) => void = () => undefined
  const answered = new Promise<BudgetQuestionAnswer>((resolve) => {
    settle = resolve
  })
  const release = registerHostQuestion(input.leadSessionId, itemId, (optionId) => {
    if (optionId === null) {
      void dismiss()
      return
    }
    settle(optionId === BUDGET_ALLOW_OPTION_ID ? 'allow' : 'continue-without')
  })
  const dismiss = async (): Promise<void> => {
    release()
    const current = input.journal.itemBody(itemId)
    if (current?.kind === 'question' && current.resolution.state === 'pending') {
      await input.journal
        .appendItem(
          identity,
          {
            ...current,
            resolution: {
              state: 'cancelled',
              selectedOptionId: null,
              resolvedBy: null,
              resolvedAt: input.now()
            }
          },
          { fence: input.fence(), turnScope: input.turnScope }
        )
        .catch(() => undefined)
    }
    settle('continue-without')
  }
  const stopCompletions = input.watch.subscribeTurnCompletions({
    id: `consult:budget:${input.consultId}`,
    emit: (event) => {
      if (
        event.type === 'completion' &&
        event.completion.sessionId === input.leadSessionId &&
        event.completion.outcome === 'cancellation'
      ) {
        void dismiss()
      }
    }
  })
  const stopJournal = await input.watch.subscribe({
    id: `consult:budget:${input.consultId}`,
    sessionId: input.leadSessionId,
    emit: () => {
      const current = input.journal.itemBody(itemId)
      if (current?.kind === 'question' && current.resolution.state === 'cancelled') {
        void dismiss()
      }
    }
  })
  try {
    await input.journal.appendItem(identity, question, {
      fence: input.fence(),
      turnScope: input.turnScope
    })
    return await answered
  } finally {
    release()
    stopCompletions()
    stopJournal()
  }
}
