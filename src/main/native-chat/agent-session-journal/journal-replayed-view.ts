import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import { viewInteractionState } from '../../../shared/view-spec/view-interaction-record'

/** A body as copied history keeps it: a decision nobody answered is closed, since the agent that
 *  asked no longer waits for it there. An accepted answer stays as it was. */
export function withoutOpenDecision(body: AgentJournalItemBody): AgentJournalItemBody {
  return body.kind === 'visual' && viewInteractionState(body)?.status === 'available'
    ? { ...body, version: body.version + 1, closed: true }
    : body
}
