// What the chat's own journal holds about the answer to a report. A host module reads it when the
// answer reaches the agent; nothing an agent or a client says can put one here.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import { joinStoredViewSpec } from '../../../shared/view-spec/stored-view-spec'
import { viewInteractionState } from '../../../shared/view-spec/view-interaction-record'
import type { AcceptedViewReply } from '../../../shared/view-spec/view-interaction-types'
import { viewReplyMessage } from '../../../shared/view-spec/view-reply-message'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { summaryIdentity } from './structured-agent-session-report-views'
import { isViewSuperseded } from './structured-agent-session-view-superseded'
import { isVisual, storedContent, visualIdentity } from './structured-agent-session-visuals'

export type ReportAnswer = {
  reply: AcceptedViewReply
  /** The message that carries the answer to the agent, word for word. */
  text: string
  /** The view's spec as the person answered it; no revision is taken after that. */
  report: unknown
  /** The agent that asked is no longer the one that reads the answer. */
  superseded: boolean
  /** The person also wrote something else since the report was shown. */
  wroteSince: boolean
}

export type SessionReportAnswers = {
  /** False where nobody can answer a view, so a question has to be put in words. */
  takesAnswers(): boolean
  /** Whether the view put its question to the person: it still waits for an answer, or has one. */
  asks(viewId: string): Promise<boolean>
  answer(viewId: string): Promise<ReportAnswer | null>
}

type ReportAnswersDeps = {
  takesAnswers: () => boolean
  record: () => AgentSessionRecord | null
  journal: () => Promise<Pick<AgentSessionJournal, 'snapshot' | 'context' | 'itemBody'>>
}

function messageText(body: AgentJournalItemBody): string | null {
  return body.kind === 'message' && body.role === 'user'
    ? body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
    : null
}

export function createReportAnswers(deps: ReportAnswersDeps): SessionReportAnswers {
  const standing = async (viewId: string) => {
    const journal = await deps.journal()
    const body = journal.itemBody(agentJournalItemKey(visualIdentity(viewId)))
    return isVisual(body) ? { journal, body, state: viewInteractionState(body) } : null
  }
  return {
    takesAnswers: deps.takesAnswers,
    asks: async (viewId) => {
      const state = (await standing(viewId))?.state
      return state?.status === 'answered' || (state?.status === 'available' && deps.takesAnswers())
    },
    answer: async (viewId) => {
      const view = await standing(viewId)
      if (view?.state?.status !== 'answered') {
        return null
      }
      const { journal, body, state } = view
      const { reply } = state
      const [carried] = viewReplyMessage({ viewId, title: body.title ?? '' }, reply).blocks
      const text = carried?.type === 'text' ? carried.text : ''
      const { items } = journal.snapshot()
      const summary = agentJournalItemKey(summaryIdentity(viewId))
      const shownAt = items.find(({ itemId }) => itemId === summary)?.sequence ?? Infinity
      return {
        reply,
        text,
        report: joinStoredViewSpec(storedContent(body), body.interaction),
        superseded: isViewSuperseded(journal, deps.record(), viewId),
        wroteSince: items.some((item) => {
          const said = item.sequence > shownAt ? messageText(item.body) : null
          return said !== null && !said.includes(text)
        })
      }
    }
  }
}
