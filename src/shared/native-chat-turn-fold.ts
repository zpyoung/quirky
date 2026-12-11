// How one transcript row reads to its turn's layout: whether it is prose that can answer the turn,
// draws at all, outlives the turn, reports a failure or explains what became of the turn. The
// journal carries no "this one is the answer" marker on a message, so these are derived.

import { AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION } from './agent-session-compaction'
import { AGENT_SESSION_QUIRKY_STOP_PRESENTATION } from './agent-session-quirky-stop'
import { nativeChatRowRendersContent } from './native-chat-row-content'
import { isStoppedBeforeStartBlock } from './native-chat-stopped-before-start'
import { nativeChatRowRendersProse } from './native-chat-trailing-run'
import {
  isBackgroundTaskBlock,
  isSubagentGroupBlock,
  type NativeChatMessage,
  type NativeChatRole
} from './native-chat-types'

/** What a turn's layout needs to know about one transcript row. Deliberately not a
 *  `NativeChatMessage`: each surface derives "renders prose" through its own
 *  row-content pass, and the layout must read the same answer that pass draws. */
export type NativeChatTurnFoldRow = {
  /** The turn this row belongs to; undefined before the first user message. */
  turnKey: string | undefined
  role: NativeChatRole
  /** Whether the row draws prose — the only thing that can be an answer. */
  rendersProse: boolean
  /** Whether the row draws anything when unfolded. One that draws nothing hides nothing, so it
   *  never makes its turn offer the disclosure. */
  draws: boolean
  /** Whether the row carries work that outlives the turn that started it: a
   *  spawn roster or a background task. That row is the durable report of how
   *  the work ended — often the only one — so it never folds. */
  outlivesTurn: boolean
  /** Whether a system row reports a failure. It competes with prose to be the
   *  turn's answer, so a turn that failed shows the error as its end. */
  reportsFailure: boolean
  /** Whether the row explains what became of the turn: a compaction's result, or
   *  that the response was interrupted. It never folds: hiding it would leave the
   *  turn's status as the only trace of it. */
  explainsTurn: boolean
}

/** How a turn's layout reads a transcript row, with the same derivation the row renders from. */
export function nativeChatTurnFoldRow(
  message: NativeChatMessage,
  turnKey: string | undefined,
  hasReceipt: boolean
): NativeChatTurnFoldRow {
  return {
    turnKey,
    role: message.role,
    rendersProse: nativeChatRowRendersProse(message),
    draws: hasReceipt || nativeChatRowRendersContent(message.blocks),
    // The raw blocks, not the renderable ones: a childless roster draws no row
    // and its plain-text twin is then the only record the spawn happened.
    outlivesTurn: message.blocks.some(
      (block) =>
        isSubagentGroupBlock(block) ||
        isBackgroundTaskBlock(block) ||
        isStoppedBeforeStartBlock(block)
    ),
    // A row about Quirky's own stop is stored red for clients that predate it; it reports no failure.
    reportsFailure: message.blocks.some(
      (block) =>
        block.type === 'text' &&
        (block.tone === 'error' || block.failure?.kind === 'usageLimitReached') &&
        block.presentation !== AGENT_SESSION_QUIRKY_STOP_PRESENTATION
    ),
    explainsTurn: message.blocks.some(
      (block) =>
        block.type === 'text' &&
        (block.presentation === 'plan-document' ||
          block.presentation === 'compaction' ||
          block.presentation === AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION ||
          block.presentation === AGENT_SESSION_QUIRKY_STOP_PRESENTATION)
    )
  }
}
