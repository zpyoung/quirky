import { agentTurnEndedUncleanly } from './agent-main-agent-verdict'
import type { ParsedAgentStatusPayload } from './agent-status-types'

const INTERROGATIVE_CUE =
  /\b(should|shall|would|could|can|do|does|did|is|are|was|were|will|may|might|which|what|how|when|where|who|whom|whose|why)\b/i
const CHOICE_CUE =
  /\b(or|either|option|options|prefer|choose|pick|confirm|proceed|let me know|want me to|approve)\b/i
const ENUMERATED_CHOICE = /^\s*(?:\d+[.)]|[-*]|\(?[a-z]\))\s+\S/im

/** The final prose paragraph when it reads as a question left for someone to answer. */
export function finalProseQuestion(message: string | null | undefined): string | null {
  if (!message) {
    return null
  }
  const paragraphs = message
    .replace(/```[\s\S]*?```/g, '\n\n')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
  const paragraph = paragraphs.at(-1) ?? ''
  if (!paragraph.includes('?')) {
    return null
  }
  return INTERROGATIVE_CUE.test(paragraph) ||
    CHOICE_CUE.test(paragraph) ||
    ENUMERATED_CHOICE.test(paragraph)
    ? paragraph
    : null
}

/**
 * Whether a worker's last message reads as a question left for someone to answer: a `?` in its
 * final paragraph, plus an interrogative word or a choice cue. Deterministic and deliberately
 * narrow, since a match parks the watcher for a human.
 */
export function looksLikeProseQuestion(message: string | null | undefined): boolean {
  return finalProseQuestion(message) !== null
}

/** A finished Codex reply that still needs an answer in its terminal, not a tool response. */
export function terminalProseQuestion(payload: ParsedAgentStatusPayload): string | null {
  if (
    payload.agentType !== 'codex' ||
    (payload.state !== 'done' &&
      !(payload.state === 'waiting' && payload.mainAgent?.state === 'done')) ||
    (payload.mainAgent !== undefined && payload.mainAgent.state !== 'done') ||
    payload.sessionBoundary === true ||
    payload.lastAssistantMessageIsToolOutput === true ||
    agentTurnEndedUncleanly(payload)
  ) {
    return null
  }
  return finalProseQuestion(payload.lastAssistantMessage)
}

/** Presents an unanswered final reply as waiting without changing the provider's turn verdict. */
export function presentTerminalProseQuestion(
  payload: ParsedAgentStatusPayload,
  stateStartedAt: number
): ParsedAgentStatusPayload {
  if (terminalProseQuestion(payload) === null) {
    return payload
  }
  return {
    ...payload,
    state: 'waiting',
    mainAgent: payload.mainAgent ?? { state: 'done', stateStartedAt },
    toolName: undefined,
    toolInput: undefined,
    interactivePrompt: undefined
  }
}
