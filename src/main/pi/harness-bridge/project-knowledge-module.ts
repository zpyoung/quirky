import { PROJECT_KNOWLEDGE_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import {
  KNOWLEDGE_FOCUS_LIMITS,
  type KnowledgeFocus
} from '../../../shared/harness-bridge/project-knowledge-contract'
import {
  defineHostModule,
  HarnessBridgeError,
  hostEvent,
  hostRequest,
  type HostModuleCall
} from './host-module'

const { requests, events, commands } = PROJECT_KNOWLEDGE_CONTRACT

function knowledgeOf({ knowledge }: HostModuleCall) {
  if (!knowledge) {
    throw new HarnessBridgeError('failed', 'this chat can’t reach its project’s knowledge')
  }
  return knowledge
}

/** The chat's own words for what waits, which phones and older clients see too. */
function reviewNote(waiting: number, verified: number): string | null {
  const parts = [
    ...(verified > 0
      ? [
          verified === 1
            ? '1 proposal is in use, because its check passes now.'
            : `${verified} proposals are in use, because their checks pass now.`
        ]
      : []),
    ...(waiting > 0
      ? [`${waiting === 1 ? '1 proposal waits' : `${waiting} proposals wait`} for your review.`]
      : [])
  ]
  return parts.length === 0 ? null : parts.join(' ')
}

const newest = (earlier: string[], latest: string[], limit: number): string[] =>
  [...earlier.filter((each) => !latest.includes(each)), ...latest].slice(-limit)

/** A restarted agent reports only what it changed since, so the chat's earlier changes are added. */
function chatFocus(earlier: KnowledgeFocus, latest: KnowledgeFocus): KnowledgeFocus {
  const { files, symbols } = KNOWLEDGE_FOCUS_LIMITS
  return {
    words: latest.words,
    files: newest(earlier.files, latest.files, files),
    symbols: newest(earlier.symbols, latest.symbols, symbols)
  }
}

/** Keeps what the agent proposes, and looks at it again once the run's checks have ended. */
export const projectKnowledge = defineHostModule(PROJECT_KNOWLEDGE_CONTRACT, {
  requests: {
    propose: hostRequest(requests.propose, async ({ callId, proposal }, call) => {
      const kept = await knowledgeOf(call).propose(callId, proposal)
      return typeof kept === 'string'
        ? { status: 'refused' as const, reason: kept }
        : { status: 'waiting' as const, ...kept }
    }),
    'report-conflict': hostRequest(requests['report-conflict'], async (conflict, call) => ({
      status: await knowledgeOf(call).reportConflict(conflict)
    })),
    review: hostRequest(requests.review, async (_params, call) => {
      const { waiting, verified } = await knowledgeOf(call).review()
      call.note(reviewNote(waiting, verified))
      return { waiting, verified }
    })
  },
  events: {
    // Read back when a request is made; nothing follows from it by itself.
    focus: hostEvent(events.focus, () => {}, chatFocus)
  },
  knowledgeDecided(waiting, call) {
    call.command('show-waiting', commands['show-waiting'], { waiting })
    call.note(reviewNote(waiting, 0), 'correct')
  }
})
