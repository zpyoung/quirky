import { agentTurnEndedUncleanly } from './agent-main-agent-verdict'
import type { ParsedAgentStatusPayload } from './agent-status-types'

const INTERROGATIVE_CUE =
  /\b(should|shall|would|could|can|do|does|did|is|are|was|were|will|may|might|which|what|how|when|where|who|whom|whose|why)\b/i
const CHOICE_CUE =
  /\b(or|either|option|options|prefer|choose|pick|confirm|proceed|let me know|want me to|approve)\b/i
const ENUMERATED_CHOICE = /^\s*(?:\d+[.)]|[-*]|\(?[a-z]\))\s+\S/im
const CHECK_RESULT =
  /^(?:all\b[^?]*\b(?:tests?|checks?)\b|tests?\b|checks?\b|lint\b|format\b|build\b)[^?]*\b(?:passed?|green|succeeded)\b/i
const AWAITING_CHOICE =
  /^(?:i(?:['’]ll| will) wait|i(?:['’]m| am) waiting|waiting) for your (?:choice|decision|selection)\b/i
const RESOLVED_CHOICE =
  /\b(?:i|we)(?:['’]ve| have)? (?:chose|chosen|picked|selected|implemented|built|went with)\b/i

/** The final prose question, including options followed by checks or an explicit wait for a choice. */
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
  if (paragraph.includes('?')) {
    return INTERROGATIVE_CUE.test(paragraph) ||
      CHOICE_CUE.test(paragraph) ||
      ENUMERATED_CHOICE.test(paragraph)
      ? paragraph
      : null
  }
  const tail = CHECK_RESULT.test(paragraph) ? paragraphs.slice(0, -1) : paragraphs
  let index = tail.length - 1
  if (AWAITING_CHOICE.test(tail[index] ?? '')) {
    while (index >= 0 && !ENUMERATED_CHOICE.test(tail[index] ?? '')) {
      if (RESOLVED_CHOICE.test(tail[index] ?? '')) {
        return null
      }
      index -= 1
    }
  }
  let choices = 0
  let question = ''
  while (index >= 0) {
    const part = tail[index] ?? ''
    const firstChoice = part.search(ENUMERATED_CHOICE)
    if (firstChoice === -1) {
      question = part
      break
    }
    choices += (part.match(/^\s*(?:\d+[.)]|[-*]|\(?[a-z]\))\s+\S/gim) ?? []).length
    question = part.slice(0, firstChoice).trim()
    if (question) {
      break
    }
    index -= 1
  }
  return choices >= 2 && question.endsWith('?') && INTERROGATIVE_CUE.test(question)
    ? question
    : null
}

/**
 * Whether a worker's last message leaves a final prose question or enumerated choice to answer.
 * Deterministic and deliberately narrow, since a match parks the watcher for a human.
 */
export function looksLikeProseQuestion(message: string | null | undefined): boolean {
  return finalProseQuestion(message) !== null
}

/** A finished reply that still needs an answer in its terminal, not a tool response. */
export function terminalProseQuestion(payload: ParsedAgentStatusPayload): string | null {
  if (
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
