import { agentTurnEndedUncleanly } from './agent-main-agent-verdict'
import type { ParsedAgentStatusPayload } from './agent-status-types'

const INTERROGATIVE_CUE =
  /\b(should|shall|would|could|can|do|does|did|is|are|was|were|will|may|might|which|what|how|when|where|who|whom|whose|why)\b/i
const CHOICE_CUE =
  /\b(or|either|option|options|prefer|choose|pick|confirm|proceed|let me know|want me to|approve)\b/i
const ENUMERATED_CHOICE = /^\s*(?:\d+[.)]|[-*]|\(?[a-z]\))\s+/im
const ENUMERATED_CHOICE_LINE = new RegExp(`(${ENUMERATED_CHOICE.source}\\S[^\\n]*)`, 'gim')
const CHECK_RESULT =
  /^(?:all\b[^?]*\b(?:tests?|checks?)\b|tests?\b|checks?\b|lint\b|format\b|build\b)[^?]*\b(?:passed?|green|succeeded)\b/i
const RESOLVED_CHOICE =
  /\b(?:i|we)(?:['’]ve| have)? (?:chose|chosen|picked|selected|went with|used|implemented|built|changed|made|set|switched|capped|added|removed|pushed|left\b[^.!?]*\bin place)\b|\b(?:i['’]m|we['’]re|i am|we are) going with\b|^going with\b|^done and pushed\b|\b(?:it['’]s|i['’]m|we['’]re|i am|we are|(?:it|this|that|everything|the (?:work|change|implementation|code|branch|pr)) (?:is|has been)) (?:done|pushed)\b/i
const NON_PROSE_QUESTION = /^\s*(?:#{1,6}\s|>)/m

function reportsCompletedWork(text: string): boolean {
  return text
    .replace(/[*_]/g, '')
    .split(/(?<=[.!?;])\s+|,\s*(?:but|and)\s+/i)
    .filter((sentence) => !CHECK_RESULT.test(sentence))
    .some((sentence) =>
      RESOLVED_CHOICE.test(
        sentence.replace(
          /\b(?:when|once|if|unless|until|before|after|will|(?:i|we)['’]ll)\b[^.!?;]*/gi,
          ''
        )
      )
    )
}

/** The final prose question, including questions followed by options or closing explanations. */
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
    if (NON_PROSE_QUESTION.test(paragraph)) {
      return null
    }
    return INTERROGATIVE_CUE.test(paragraph) ||
      CHOICE_CUE.test(paragraph) ||
      ENUMERATED_CHOICE.test(paragraph)
      ? paragraph
      : null
  }
  const blocks = paragraphs
    .flatMap((part) => part.split(ENUMERATED_CHOICE_LINE))
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  let closingParagraphs = 0
  let choicesAfter = 0
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const question = blocks[index] ?? ''
    const plainText = question.replace(/[*_]/g, '')
    if (NON_PROSE_QUESTION.test(question)) {
      return null
    }
    if (ENUMERATED_CHOICE.test(question)) {
      choicesAfter += 1
      continue
    }
    if (plainText.includes('?')) {
      if (!plainText.endsWith('?') || !INTERROGATIVE_CUE.test(plainText)) {
        return null
      }
      if (choicesAfter >= 2) {
        return question
      }
      let before = index - 1
      const gap = blocks[before] ?? ''
      if (!ENUMERATED_CHOICE.test(gap)) {
        if (NON_PROSE_QUESTION.test(gap) || reportsCompletedWork(gap) || gap.includes('?')) {
          return null
        }
        before -= 1
      }
      let choicesBefore = 0
      while (before >= 0 && ENUMERATED_CHOICE.test(blocks[before] ?? '')) {
        choicesBefore += 1
        before -= 1
      }
      return choicesBefore >= 2 ? question : null
    }
    if (reportsCompletedWork(question)) {
      return null
    }
    if (CHECK_RESULT.test(plainText)) {
      continue
    }
    closingParagraphs += 1
    if (choicesAfter > 0 || closingParagraphs > 2) {
      return null
    }
  }
  return null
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
