import {
  agentTurnEndedUncleanly,
  type AgentMainAgentVerdictSource
} from './agent-main-agent-verdict'
import type { ParsedAgentStatusPayload } from './agent-status-types'
import { findClaimMarkers } from './avatar/avatar-envelopes'
import { INBOX_ITEM_TITLE_MAX } from './avatar/avatar-types'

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
const QUOTED_TEXT = /(?<!\d)"[^"\n]*"|“[^”\n]*”/g
const ANSWER_REQUEST =
  /\b(?:tell me|let me know|should i|shall i|want me to|do you want|your call)\b/i
const CHOICE_QUESTION = /\b(?:which|prefer|pick|choose|either)\b/i
const BOLD_LABEL = /\*\*[^*\n]*\?[^*\n]*\*\*(?=\s*:)|\*\*[^*\n]*\?["”]?:\*\*/g

/** Text with no question marks that only belong to code, links, labels or a name quoted mid-sentence. */
function withoutNamedQuestionMarks(text: string): string {
  return text
    .replace(/`[^`\n]*`/g, ' code ')
    .replace(/\bhttps?:\/\/[^\s)>\]]+/g, (url) => {
      const closing = /[?!.,;:]+$/.exec(url)?.[0]
      return closing ? ` link${closing}` : ' link '
    })
    .replace(BOLD_LABEL, ' label ')
    .replace(QUOTED_TEXT, (quoted, offset: number, whole: string) => {
      const rest = whole.slice(offset + quoted.length).split('\n', 1)[0] ?? ''
      return /[\p{L}\p{N}]/u.test(rest) && !ANSWER_REQUEST.test(rest) ? ' name ' : quoted
    })
}

function asksSomething(text: string): boolean {
  return withoutNamedQuestionMarks(text).includes('?')
}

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
  if (asksSomething(paragraph)) {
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
    const plainText = withoutNamedQuestionMarks(question).replace(/[*_]/g, '')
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
          asksSomething(gap)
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

function withoutClaimMarkers(text: string): string {
  return findClaimMarkers(text).reduceRight(
    (rest, { index, length }) => `${rest.slice(0, index)} ${rest.slice(index + length)}`,
    text
  )
}

/** Prose as a reader sees it rendered: no markdown marks, link targets or claim markers. */
function plainProse(text: string): string {
  return withoutClaimMarkers(text)
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]/g, '$1')
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+)/, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/(^|[^\w*])\*(\S[^*\n]*?)\*(?!\w)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
}

function choicesOffered(message: string, question: string): string[] {
  const at = message.lastIndexOf(question)
  const after = at === -1 ? '' : message.slice(at + question.length)
  const listed = [...after.matchAll(ENUMERATED_CHOICE_LINE)].map((match) => match[1] ?? '')
  const headed = [...message.matchAll(new RegExp(OPTION_HEADING.source, 'gim'))].map(
    (match) => match[0]
  )
  const choices = listed.length >= 2 ? listed : headed.length >= 2 ? headed : []
  return choices.map(plainProse).filter(Boolean)
}

type ListedChoices = { lead: string; items: string[] }

/** The list items in a paragraph, with continuation lines kept on their item. */
function listedChoices(paragraph: string): ListedChoices | null {
  const lines = paragraph.split('\n')
  const first = lines.findIndex((line) => ENUMERATED_CHOICE.test(line))
  if (first === -1) {
    return null
  }
  const items: string[] = []
  for (const line of lines.slice(first)) {
    if (ENUMERATED_CHOICE.test(line)) {
      items.push(line.trim())
    } else {
      items[items.length - 1] = `${items.at(-1) ?? ''} ${line.trim()}`
    }
  }
  return items.length >= 2 ? { lead: lines.slice(0, first).join('\n'), items } : null
}

/** The sentences of one line, up to the last one that asks. */
function askingSentences(line: string): string[] {
  const sentences = line.split(/(?<=[.!?…]["”)*_]*)\s+(?=["“(*_[`]*[\p{Lu}\p{N}])/u)
  const last = sentences.findLastIndex((sentence) => asksSomething(sentence))
  return (last === -1 ? sentences : sentences.slice(0, last + 1)).map(plainProse).filter(Boolean)
}

/** The list a "which one?" question picks from when it comes before the question, and what asks it. */
function choicesBefore(text: string): ListedChoices | null {
  const paragraphs = text
    .replace(/```[\s\S]*?```/g, '\n\n')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
  for (let gap = 0; gap <= 1; gap += 1) {
    const index = paragraphs.length - 1 - gap
    const listed = listedChoices(paragraphs[index] ?? '')
    if (listed) {
      const lead = listed.lead || (paragraphs[index - 1] ?? '')
      return { lead: asksSomething(lead) ? lead : '', items: listed.items }
    }
    if (asksSomething(paragraphs[index] ?? '')) {
      return null
    }
  }
  return null
}

/** A long choice cut to its label: the words before its first colon or full stop. */
function choiceLabel(choice: string): string {
  return /^(.{3,}?[^\s.]{2,}[.!?:])(?=\s|$)/.exec(choice)?.[1] ?? choice
}

/**
 * The final prose question as one plain line for a row: the sentence that asks, what leads up to
 * it in the same paragraph or list item, and the choices it names. Null when nothing is asked.
 */
export function finalProseQuestionTitle(message: string | null | undefined): string | null {
  const question = message ? finalProseQuestion(message) : null
  if (!message || question === null) {
    return null
  }
  const lines = question.split('\n')
  const askingLines = lines.flatMap((line, index) => (asksSomething(line) ? [index] : []))
  const asking = askingLines.at(-1) ?? -1
  const asked =
    askingLines.length > 1
      ? askingLines.map((index) => plainProse(lines[index] ?? '')).filter(Boolean)
      : askingSentences(asking === -1 ? question : (lines[asking] ?? ''))
  const listedInQuestion = asking === -1 ? [] : lines.slice(asking + 1)
  let choices = listedInQuestion.some((line) => ENUMERATED_CHOICE.test(line))
    ? listedInQuestion.map(plainProse).filter(Boolean)
    : choicesOffered(message, question)
  if (choices.length === 0 && asking !== -1 && CHOICE_QUESTION.test(asked.join(' '))) {
    const at = message.lastIndexOf(question)
    const before = choicesBefore(
      `${at === -1 ? '' : message.slice(0, at)}\n\n${lines.slice(0, asking).join('\n')}`
    )
    if (before) {
      choices = before.items.map(plainProse).filter(Boolean)
      const lead = before.lead.split('\n').findLast((line) => asksSomething(line))
      asked.unshift(...(lead ? askingSentences(lead) : []))
    }
  }
  const offeredWith = (shown: string[]) =>
    shown.length === 0 ? '' : ` ${shown.map((choice) => choice.replace(/[.;,:]+$/, '')).join('; ')}`
  let offered = offeredWith(choices)
  if (asked.join(' ').length + offered.length > INBOX_ITEM_TITLE_MAX) {
    offered = offeredWith(choices.map(choiceLabel))
  }
  while (asked.length > 1 && asked.join(' ').length + offered.length > INBOX_ITEM_TITLE_MAX) {
    asked.shift()
  }
  return `${asked.join(' ')}${offered}`.trim()
}

/**
 * Whether a worker's last message leaves a final prose question or enumerated choice to answer.
 * Deterministic and deliberately narrow, since a match parks the watcher for a human.
 */
export function looksLikeProseQuestion(message: string | null | undefined): boolean {
  return finalProseQuestion(message) !== null
}

export type ProseQuestionRow = AgentMainAgentVerdictSource &
  Pick<
    ParsedAgentStatusPayload,
    'sessionBoundary' | 'lastAssistantMessage' | 'lastAssistantMessageIsToolOutput'
  >

/** A finished reply that still needs an answer in its terminal, not a tool response. */
export function terminalProseQuestion(payload: ProseQuestionRow): string | null {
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
