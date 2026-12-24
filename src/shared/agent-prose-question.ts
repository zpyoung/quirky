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
const OPTION_HEADING = /^(#{1,6})[ \t]+option[ \t]+([a-z]|\d+)(?=[ \t:—–-]|$)[^\n]*(?:\n|$)/i
const OPTION_DETAIL = /^(\w[\w ’'-]{0,40}):\s/

type QuestionBlock = {
  text: string
  heading?: { level: number; label: string }
}

/** Keep a headed alternative's feature bullets from counting as separate choices. */
function proseQuestionBlocks(paragraphs: string[]): QuestionBlock[] {
  const sections = paragraphs.flatMap((paragraph) =>
    paragraph.split(/\n(?=#{1,6}[ \t])/).flatMap((section) => {
      const heading = OPTION_HEADING.exec(section)
      return heading
        ? [heading[0].trim(), section.slice(heading[0].length).trim()].filter(Boolean)
        : [section]
    })
  )
  const blocks: QuestionBlock[] = []
  let precedingDetails = new Set<string>()
  for (let index = 0; index < sections.length; index += 1) {
    const paragraph = sections[index] ?? ''
    const heading = OPTION_HEADING.exec(paragraph)
    if (heading) {
      const following = sections.slice(index + 1, index + 5)
      const nextHeading = following.findIndex((section) => NON_PROSE_QUESTION.test(section))
      const nextIsOption = nextHeading !== -1 && OPTION_HEADING.test(following[nextHeading] ?? '')
      const content = following.slice(0, nextHeading === -1 ? 3 : nextHeading)
      const listStart = content.slice(0, 2).findIndex((section) => ENUMERATED_CHOICE.test(section))
      const list = content[listStart] ?? ''
      const independentList = /^\s*\d+[.)]\s/.test(list)
      let bodySize =
        listStart === -1
          ? nextIsOption
            ? content.length
            : Math.min(1, content.length)
          : listStart + 1
      while (bodySize > 0 && bodySize < Math.min(3, content.length)) {
        const detail = OPTION_DETAIL.exec(
          (content[bodySize] ?? '').replace(/[*_]/g, '')
        )?.[1]?.toLowerCase()
        if (!detail || (!nextIsOption && !precedingDetails.has(detail))) {
          break
        }
        bodySize += 1
      }
      if (!independentList && bodySize >= 1 && bodySize <= 3) {
        blocks.push({
          text: [paragraph, ...content.slice(0, bodySize)].join('\n\n'),
          heading: { level: heading[1]?.length ?? 0, label: heading[2]?.toLowerCase() ?? '' }
        })
        precedingDetails = new Set(
          content.slice(0, bodySize).flatMap((section) => {
            const detail = OPTION_DETAIL.exec(section.replace(/[*_]/g, ''))?.[1]?.toLowerCase()
            return detail ? [detail] : []
          })
        )
        index += bodySize
        continue
      }
    }
    precedingDetails.clear()
    blocks.push(
      ...paragraph
        .split(ENUMERATED_CHOICE_LINE)
        .map((text) => ({ text: text.trim() }))
        .filter((block) => block.text.length > 0)
    )
  }
  return blocks
}

function isChoiceBlock(block: QuestionBlock | undefined): boolean {
  return block !== undefined && (block.heading !== undefined || ENUMERATED_CHOICE.test(block.text))
}

function hasAlternatives(choices: QuestionBlock[]): boolean {
  if (choices.length < 2) {
    return false
  }
  const level = choices[0]?.heading?.level
  return level === undefined
    ? choices.every((choice) => choice.heading === undefined)
    : choices.every((choice) => choice.heading?.level === level) &&
        new Set(choices.map((choice) => choice.heading?.label)).size === choices.length
}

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
  const blocks = proseQuestionBlocks(paragraphs)
  let closingParagraphs = 0
  const choicesAfter: QuestionBlock[] = []
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]
    const question = block?.text ?? ''
    const plainText = question.replace(/[*_]/g, '')
    if (block && isChoiceBlock(block)) {
      choicesAfter.push(block)
      continue
    }
    if (NON_PROSE_QUESTION.test(question)) {
      return null
    }
    if (plainText.includes('?')) {
      if (!plainText.endsWith('?') || !INTERROGATIVE_CUE.test(plainText)) {
        return null
      }
      if (hasAlternatives(choicesAfter)) {
        return question
      }
      let before = index - 1
      let gapParagraphs = 0
      while (before >= 0 && !isChoiceBlock(blocks[before])) {
        const gap = blocks[before]?.text ?? ''
        gapParagraphs += 1
        if (
          gapParagraphs > 2 ||
          NON_PROSE_QUESTION.test(gap) ||
          reportsCompletedWork(gap) ||
          gap.includes('?')
        ) {
          return null
        }
        before -= 1
      }
      if (gapParagraphs > (blocks[before]?.heading ? 2 : 1)) {
        return null
      }
      const choicesBefore: QuestionBlock[] = []
      while (before >= 0 && isChoiceBlock(blocks[before])) {
        const choice = blocks[before]
        if (choice) {
          choicesBefore.push(choice)
        }
        before -= 1
      }
      return hasAlternatives(choicesBefore) ? question : null
    }
    if (reportsCompletedWork(question)) {
      return null
    }
    if (CHECK_RESULT.test(plainText)) {
      continue
    }
    closingParagraphs += 1
    if (choicesAfter.length > 0 || closingParagraphs > 2) {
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
