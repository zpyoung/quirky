import type {
  AgentJournalApprovalItem,
  AgentJournalQuestionItem
} from './agent-session-journal-types'
import {
  agentSessionPromptQuestions,
  legacyAgentSessionQuestionAnswers
} from './agent-session-question-answer'
import type { NativeChatAskRowSubject } from './native-chat-ask-row'

/** Desktop's fallbacks for its translations; the phone's words. */
export const NATIVE_CHAT_RECEIPT_COPY = {
  emptyAnswer: 'Empty answer',
  unavailable: 'Selected answer unavailable',
  resolved: 'Resolved',
  cancelled: 'Cancelled',
  resolver: 'Answered on {{device}}',
  cancelledBy: 'Cancelled on {{device}}'
} as const

export type NativeChatResolvedPrompt = AgentJournalApprovalItem | AgentJournalQuestionItem
/** `answer` is '' for an explicitly empty text answer and null when the answer cannot be read. */
export type NativeChatReceiptAnswer = { question: string | null; answer: string | null }

export function nativeChatReceiptAnswers(
  body: NativeChatResolvedPrompt
): NativeChatReceiptAnswer[] {
  if (body.resolution.state !== 'resolved') {
    return []
  }
  const selected = body.resolution.selectedOptionId
  if (body.kind === 'question') {
    // Rows written before hosts recorded structured answers carry only the packed form.
    const answers =
      body.resolution.answers ??
      (selected ? legacyAgentSessionQuestionAnswers(body, selected) : null)
    return agentSessionPromptQuestions(body).map((question) => {
      const answer = answers?.find((entry) => entry.questionId === question.id)
      const labels = answer?.optionIds.map(
        (id) => question.options.find((option) => option.id === id)?.label
      )
      const valid = labels?.every((label) => label !== undefined)
      const parts = [...(labels ?? []), ...(answer?.other?.trim() ? [answer.other] : [])]
      return {
        question: body.questions ? question.question : null,
        answer: !valid
          ? null
          : parts.length > 0
            ? parts.join(' · ')
            : answer?.other !== undefined
              ? ''
              : null
      }
    })
  }
  const option = body.options.find((option) => option.id === selected)
  return [{ question: null, answer: option?.label ?? null }]
}

/** What an approval asked to do, in one line: the command its detail names, else a one-line
 *  detail, else its description, display name or title. */
export function nativeChatApprovalSubject(
  body: Pick<AgentJournalApprovalItem, 'detail' | 'description' | 'displayName' | 'title'>
): string {
  const detail = body.detail?.trim()
  if (detail) {
    const command = commandIn(detail)
    if (command !== null) {
      return command
    }
    if (!detail.includes('\n')) {
      return detail
    }
  }
  return body.description ?? body.displayName ?? body.title
}

function commandIn(detail: string): string | null {
  if (!detail.startsWith('{')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(detail)
    return typeof parsed === 'object' &&
      parsed !== null &&
      'command' in parsed &&
      typeof parsed.command === 'string' &&
      parsed.command.trim() !== ''
      ? parsed.command
      : null
  } catch {
    return null
  }
}

/** One question of an answered or cancelled question prompt, as its receipt bubble lists it. */
export type NativeChatReceiptChoice = {
  /** The question's id within its prompt. */
  id: string
  question: string
  /** Every offered option in order, numbered from 1, with the picked ones marked. */
  options: { number: number; label: string; selected: boolean }[]
  /** What the owner typed instead of or beside a pick: '' for an explicitly empty answer, null
   *  when none was typed. */
  other: string | null
  /** The recorded answer names an option this prompt never offered. */
  unreadable: boolean
}

/**
 * A question prompt's options with the owner's picks, per question: the host's structured answers
 * first, else the packed form older hosts record. A cancelled or pending prompt marks nothing, so
 * its receipt shows what was asked and never implies an answer.
 */
export function nativeChatReceiptChoices(
  body: AgentJournalQuestionItem
): NativeChatReceiptChoice[] {
  const selected = body.resolution.selectedOptionId
  const answers =
    body.resolution.state !== 'resolved'
      ? null
      : (body.resolution.answers ??
        (selected ? legacyAgentSessionQuestionAnswers(body, selected) : null))
  return agentSessionPromptQuestions(body).map((question) => {
    const answer = answers?.find((entry) => entry.questionId === question.id)
    const picked = new Set(answer?.optionIds ?? [])
    return {
      id: question.id,
      question: question.question,
      options: question.options.map((option, index) => ({
        number: index + 1,
        label: option.label,
        selected: picked.has(option.id)
      })),
      other: answer?.other === undefined ? null : answer.other.trim() ? answer.other : '',
      unreadable:
        body.resolution.state === 'resolved' &&
        (answer === undefined ||
          [...picked].some((id) => !question.options.some((option) => option.id === id)))
    }
  })
}

/** Null for an approval, which shows its title instead. */
export function nativeChatReceiptSubject(
  body: NativeChatResolvedPrompt
): NativeChatAskRowSubject | null {
  if (body.kind !== 'question') {
    return null
  }
  if (body.questions && body.questions.length > 1) {
    return { kind: 'questions', questions: body.questions.map((entry) => entry.question) }
  }
  // Claude keeps a generic grouped label for a single multi-select question. Use it after
  // resolution so the answer's question line is not repeated in the heading.
  return {
    kind: 'question',
    text:
      body.resolution.state !== 'pending' &&
      body.questions?.length === 1 &&
      body.questions[0]?.question !== body.question
        ? body.question
        : (body.questions?.[0]?.question ?? body.question)
  }
}

/** The question line above an answer, or null where the ask row already says it. */
export function nativeChatReceiptAnswerHeading(
  subject: NativeChatAskRowSubject | null,
  answer: NativeChatReceiptAnswer
): string | null {
  return answer.question && !(subject?.kind === 'question' && answer.question === subject.text)
    ? answer.question
    : null
}
