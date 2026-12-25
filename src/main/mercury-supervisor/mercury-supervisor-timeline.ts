// A Mercury chat's rows, said in the shared timeline grammar, so its turns, replies, tools and
// prompts land in the structured-session journal the Avatar and Bots panes already render. The
// assembler owns every journal write: this only names what Mercury reported, keyed by its own ids.

import { createHash } from 'node:crypto'
import type { AgentJournalItemBody } from '../../shared/agent-session-journal-types'
import type { MercuryChatUpdate } from '../mercury/mercury-chat-projection'
import type {
  ProviderTimelineEvent,
  ProviderTimelineItemBody
} from '../native-chat/agent-session-timeline/provider-timeline-event'

const PROMPT_PREFIX = 'mercury:prompt:'

function isItemBody(body: AgentJournalItemBody): body is ProviderTimelineItemBody {
  return body.kind !== 'turn' && body.kind !== 'approval' && body.kind !== 'question'
}

function settled(body: ProviderTimelineItemBody): boolean {
  return 'state' in body && body.state !== undefined && body.state !== 'running'
}

/** The timeline events one Mercury update says; an update that changes no row says none. */
export function mercuryTimelineEvents(
  update: MercuryChatUpdate,
  now: number
): ProviderTimelineEvent[] {
  switch (update.kind) {
    case 'item': {
      const { itemId, turnId, body } = update.item
      const join = turnId ? { join: { turn: turnId } } : {}
      if (body.kind === 'turn') {
        if (body.state === 'running' && turnId) {
          return [{ type: 'turn.open', turn: turnId, at: body.startedAt ?? now }]
        }
        // a failed end also holds queued messages until a person has seen the turn
        return body.state === 'unverifiable' && turnId
          ? [{ type: 'turn.end', turn: turnId, at: now, state: 'interrupted', outcome: 'failure' }]
          : []
      }
      if (body.kind === 'approval' || body.kind === 'question') {
        return body.resolution?.state === 'pending'
          ? [{ type: 'request.open', request: itemId, body, ...join }]
          : []
      }
      if (!isItemBody(body)) {
        return []
      }
      return [{ type: settled(body) ? 'item.close' : 'item.update', item: itemId, body, ...join }]
    }
    case 'turn-ended':
      return [
        {
          type: 'turn.end',
          turn: update.admissionId,
          at: now,
          state: update.state === 'completed' ? 'completed' : 'interrupted',
          ...(update.outcome ? { outcome: update.outcome } : {})
        }
      ]
    case 'prompt-closed':
      return [{ type: 'request.withdrawn', request: mercuryPromptRequestKey(update.promptId) }]
    case 'prompt-opened':
    case 'resync':
    case 'policy':
      return []
  }
}

/** The turn an update leaves with nothing running: one that ended, or one Mercury lost track of. */
export function mercuryTurnOver(update: MercuryChatUpdate): string | null {
  if (update.kind === 'turn-ended') {
    return update.admissionId
  }
  return update.kind === 'item' &&
    update.item.body.kind === 'turn' &&
    update.item.body.state === 'unverifiable'
    ? update.item.turnId
    : null
}

/** The request key a Mercury prompt's card is written under. */
export function mercuryPromptRequestKey(promptId: string): string {
  return `${PROMPT_PREFIX}${promptId}`
}

/**
 * Drops an item update that repeats the body last sent for its item, as a row replayed on attach
 * and then held during a send would. Any changed body passes, including one that returns to an
 * earlier revision, so no real revision is lost.
 */
export class MercuryRowRevisions {
  private readonly sent = new Map<string, string>()

  fresh(updates: readonly MercuryChatUpdate[]): MercuryChatUpdate[] {
    return updates.filter((update) => {
      if (update.kind !== 'item') {
        return true
      }
      const digest = createHash('sha256').update(JSON.stringify(update.item.body)).digest('hex')
      if (this.sent.get(update.item.itemId) === digest) {
        return false
      }
      this.sent.set(update.item.itemId, digest)
      return true
    })
  }
}
