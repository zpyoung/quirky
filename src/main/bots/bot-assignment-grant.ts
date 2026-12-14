import type { BotChat } from '../../shared/bots/bot-types'
import type { MercuryToolGrant } from '../mercury/mercury-execution-policy'
import type { MercuryProfileRef } from '../mercury/mercury-profile-store'
import { budgetCap } from './bot-assignment-rules'
import type { BotAssignmentStore } from './bot-assignment-store'
import type { BotAssignmentCore, BotAssignmentsDeps } from './bot-assignments'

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

/**
 * Takes delegation back from the live chats on settled native research items: every chat of
 * their bots whose item is one of them and whose session is open, on whichever host chat it is.
 * A cancel then stops the turns those chats still run, a delegated child inside one included, so
 * nothing it would do next happens; what it already did outside the chat stays done. Items whose
 * stop wasn't confirmed come back, so they can say so.
 */
export function assignmentDelegationRevoker(deps: {
  listChats(botId: string): readonly BotChat[]
  revoke(chatKeys: readonly string[], reason: string): Promise<void>
  /** Stops these chats' running turns; returns the chat keys whose stop wasn't confirmed. */
  stopTurns?(chatKeys: readonly string[]): Promise<readonly string[]>
}): NonNullable<BotAssignmentsDeps['revokeDelegation']> {
  return async (items, outcome) => {
    const wanted = new Set(items.map(({ itemId }) => itemId))
    const itemByChat = new Map(
      [...new Set(items.map(({ botId }) => botId))]
        .flatMap((botId) => deps.listChats(botId))
        .flatMap((chat) =>
          chat.itemId != null && wanted.has(chat.itemId) && chat.sessionId !== null
            ? [[chat.sessionId, chat.itemId] as const]
            : []
        )
    )
    const chatKeys = [...itemByChat.keys()]
    if (chatKeys.length === 0) {
      return { unconfirmedItemIds: [] }
    }
    await deps.revoke(chatKeys, 'assignment_settled')
    if (outcome !== 'canceled' || deps.stopTurns === undefined) {
      return { unconfirmedItemIds: [] }
    }
    const unconfirmed = await deps.stopTurns(chatKeys)
    return {
      unconfirmedItemIds: [
        ...new Set(unconfirmed.flatMap((chatKey) => itemByChat.get(chatKey) ?? []))
      ]
    }
  }
}
