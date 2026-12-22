import {
  isNewerApprovalSubject,
  isPlanApprovalSubject
} from '../../../../shared/agent-session-approval-subject'
import { approvalBlockedPathToShow } from '../../../../shared/agent-session-approval-blocked-path'
import {
  agentSessionPromptQuestions,
  type AgentSessionPromptResponse,
  type AgentSessionQuestionAnswer
} from '../../../../shared/agent-session-question-answer'
import type {
  AgentJournalApprovalItem,
  AgentJournalQuestionItem
} from '../../../../shared/agent-session-journal-types'
import type { ChatViewAnswer, ChatViewRequest } from '../../../../packages/plugin-sdk/chat-view'
import type { StructuredPromptItem } from '../native-chat/use-structured-agent-session'

const APPROVAL_QUESTION_ID = 'q1'

const projected = new WeakMap<StructuredPromptItem, ChatViewRequest>()
const sources = new WeakMap<ChatViewRequest, StructuredPromptItem>()

/** The prompt a request was made from; none for a request a view built or copied. */
export function chatViewRequestSource(request: ChatViewRequest): StructuredPromptItem | undefined {
  return sources.get(request)
}

function choices(options: readonly { id: string; label: string; description?: string }[]) {
  return options.map(({ id, label, description }) => ({
    id,
    label,
    ...(description ? { detail: description } : {})
  }))
}

/** A subject this build can't show is not approved here, as on the built-in card. */
function approvalOptions(body: AgentJournalApprovalItem): AgentJournalApprovalItem['options'] {
  return isNewerApprovalSubject(body.subject) ? [] : body.options
}

function approvalRequest(id: string, body: AgentJournalApprovalItem): ChatViewRequest {
  const title = body.displayName ?? body.title
  const plan = isPlanApprovalSubject(body.subject) ? body.subject : null
  const blockedPath = approvalBlockedPathToShow({ ...body, detail: body.detail ?? undefined })
  const detail = [body.description, body.decisionReason, blockedPath, plan?.text ?? body.detail]
    .filter(Boolean)
    .join('\n')
  return {
    id,
    kind: 'approval',
    title,
    ...(detail ? { detail } : {}),
    questions: [
      {
        id: APPROVAL_QUESTION_ID,
        prompt: title,
        choices: choices(approvalOptions(body)),
        multiple: false,
        allowsText: false
      }
    ]
  }
}

function questionRequest(id: string, body: AgentJournalQuestionItem): ChatViewRequest {
  const questions = agentSessionPromptQuestions(body)
  return {
    id,
    kind: 'question',
    title: questions[0]?.header ?? questions[0]?.question ?? body.question,
    questions: questions.map((question) => ({
      id: question.id,
      prompt: question.question,
      choices: choices(question.options),
      multiple: question.multiSelect,
      allowsText: Boolean(question.freeTextQuestionId)
    }))
  }
}

export function chatViewRequest(prompt: StructuredPromptItem): ChatViewRequest {
  let request = projected.get(prompt)
  if (!request) {
    request =
      prompt.body.kind === 'approval'
        ? approvalRequest(prompt.itemId, prompt.body)
        : questionRequest(prompt.itemId, prompt.body)
    projected.set(prompt, request)
    sources.set(request, prompt)
  }
  return request
}

/** A view's answer as the built-in cards would send it; null for one they could not have given. */
export function chatViewPromptResponse(
  prompt: StructuredPromptItem,
  answer: ChatViewAnswer
): AgentSessionPromptResponse | null {
  const given = Array.isArray(answer?.answers) ? answer.answers : []
  if (prompt.body.kind === 'approval') {
    // Read from the prompt: the request made from it is in the view's hands.
    const optionId = given[0]?.choiceIds?.[0]
    return given.length === 1 &&
      given[0]?.questionId === APPROVAL_QUESTION_ID &&
      given[0]?.choiceIds.length === 1 &&
      approvalOptions(prompt.body).some((option) => option.id === optionId) &&
      optionId !== undefined
      ? { kind: 'option', optionId }
      : null
  }
  const questions = agentSessionPromptQuestions(prompt.body)
  if (given.length !== questions.length) {
    return null
  }
  const answers: AgentSessionQuestionAnswer[] = []
  for (const question of questions) {
    const reply = given.find((entry) => entry?.questionId === question.id)
    const optionIds = Array.isArray(reply?.choiceIds) ? [...new Set(reply.choiceIds)] : null
    if (
      !optionIds ||
      optionIds.some((id) => !question.options.some((option) => option.id === id))
    ) {
      return null
    }
    const typed = typeof reply?.text === 'string' ? reply.text : undefined
    if (typed !== undefined && !question.freeTextQuestionId) {
      return null
    }
    const allowEmpty = question.freeTextInput?.allowEmpty === true
    const trimmed = allowEmpty ? typed : typed?.trim()
    const other = trimmed !== undefined && (trimmed !== '' || allowEmpty) ? trimmed : undefined
    const count = optionIds.length + (other === undefined ? 0 : 1)
    if (count === 0 || (!question.multiSelect && count > 1)) {
      return null
    }
    answers.push({
      questionId: question.id,
      optionIds,
      ...(other === undefined ? {} : { other })
    })
  }
  return { kind: 'answers', answers }
}

/** A built-in card's response in the view's terms. */
export function chatViewAnswerOf(
  request: ChatViewRequest,
  response: AgentSessionPromptResponse
): ChatViewAnswer {
  return response.kind === 'option'
    ? {
        answers: [{ questionId: request.questions[0]?.id ?? '', choiceIds: [response.optionId] }]
      }
    : {
        answers: response.answers.map(({ questionId, optionIds, other }) => ({
          questionId,
          choiceIds: optionIds,
          ...(other === undefined ? {} : { text: other })
        }))
      }
}
