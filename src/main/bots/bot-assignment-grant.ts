import type { BotChat } from '../../shared/bots/bot-types'
import type { MercuryToolGrant } from '../mercury/mercury-execution-policy'
import type { MercuryProfileRef } from '../mercury/mercury-profile-store'
import { budgetCap } from './bot-assignment-rules'
import type { BotAssignmentStore } from './bot-assignment-store'
import type { BotAssignmentCore } from './bot-assignments'

/** Mercury's own bounded delegation tool: at most 6 tasks a call, and children cannot delegate. */
export const MERCURY_DELEGATION_TOOL = 'delegate_task'

export type BotAssignmentGrantDeps = {
  chatBySession(sessionId: string): BotChat | null
  rows: Pick<BotAssignmentStore, 'byItem'>
  lineage: BotAssignmentCore['lineage']
  now: () => number
}

/**
 * The grants a bot's Mercury chat gets from its assignment, worked out again at every bind so a
 * cancel, a finish or a lapsed deadline takes them away at the next one. Only native research
 * gets one, Mercury's delegation tool, and only while the chat's item carries it, the bot owns it,
 * every assignment above it is still open and still permits research, its deadline hasn't passed
 * and it has a spending cap. Every other tool and restriction stays the bind's own, so delegated
 * children inherit them and nothing widens.
 */
export function assignmentGrantContributor(
  deps: BotAssignmentGrantDeps
): (ref: MercuryProfileRef, chatKey: string) => readonly MercuryToolGrant[] {
  return (ref, chatKey) => {
    if (ref.role !== 'bot') {
      return []
    }
    const chat = deps.chatBySession(chatKey)
    if (chat === null || chat.botId !== ref.botId || chat.itemId == null) {
      return []
    }
    const row = deps.rows.byItem(chat.itemId)
    if (row === null || row.botId !== ref.botId || row.executor.kind !== 'native') {
      return []
    }
    const cap = budgetCap(row.budgetRef)
    const live =
      deps
        .lineage(row)
        .every((entry) => entry.state === 'open' && entry.permittedActions.includes('research')) &&
      (row.deadlineAt === null || row.deadlineAt > deps.now()) &&
      cap !== null &&
      cap > 0
    return live ? [{ name: MERCURY_DELEGATION_TOOL, source: 'delegation', required: true }] : []
  }
}
