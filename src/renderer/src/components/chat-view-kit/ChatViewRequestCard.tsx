import type {
  ChatRequestCardProps,
  ChatViewRequest
} from '../../../../packages/plugin-sdk/chat-view'
import type { AgentJournalResolution } from '../../../../shared/agent-session-journal-types'
import type { AgentSessionPromptResponse } from '../../../../shared/agent-session-question-answer'
import type { StructuredPromptItem } from '../native-chat/use-structured-agent-session'
import { ApprovalCard, ChatQuestionCard } from '../chat/turn/AskRow'
import { useChatViewKitSlice } from './chat-view-kit-store'
import { ChatViewKitPieceEnv } from './ChatViewKitPieceEnv'
import { chatViewAnswerOf, chatViewRequestSource } from './chat-view-requests'

const PENDING: AgentJournalResolution = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
}

/** A request the view built itself, in the shape the cards draw. */
function promptFromRequest(request: ChatViewRequest): StructuredPromptItem {
  const options = (choices: ChatViewRequest['questions'][number]['choices']) =>
    choices.map(({ id, label, detail }) => ({
      id,
      label,
      ...(detail ? { description: detail } : {})
    }))
  const row = { itemId: request.id, revision: 0, sequence: 0, observedAt: 0 }
  const [first] = request.questions
  return request.kind === 'approval'
    ? {
        ...row,
        body: {
          kind: 'approval',
          title: request.title,
          detail: request.detail ?? null,
          options: options(first?.choices ?? []),
          resolution: PENDING
        }
      }
    : {
        ...row,
        body: {
          kind: 'question',
          question: first?.prompt ?? request.title,
          options: [],
          questions: request.questions.map((question) => ({
            id: question.id,
            question: question.prompt,
            multiSelect: question.multiple,
            options: options(question.choices),
            ...(question.allowsText ? { freeTextQuestionId: question.id } : {})
          })),
          resolution: PENDING
        }
      }
}

export function ChatViewRequestCard({
  request,
  onAnswer
}: ChatRequestCardProps): React.JSX.Element | null {
  const session = useChatViewKitSlice('session')
  const { answer } = useChatViewKitSlice('requests')
  const own = chatViewRequestSource(request) !== undefined
  const live = session.wiring.controller.prompts.find((prompt) => prompt.itemId === request.id)
  // The chat's own request that is no longer waiting has nothing to answer.
  if (own && !live) {
    return null
  }
  const item = own && live ? live : promptFromRequest(request)
  const turnEnv = {
    ...session.turnEnv,
    respond: async (prompt: StructuredPromptItem, response: AgentSessionPromptResponse) => {
      if (onAnswer) {
        onAnswer(chatViewAnswerOf(request, response))
      } else if (own) {
        await session.turnEnv.respond(prompt, response)
      } else {
        await answer(request.id, chatViewAnswerOf(request, response))
      }
    },
    cancelAsk: () => {
      if (live) {
        session.turnEnv.cancelAsk(live)
      }
    }
  }
  const key = `${item.itemId}:${item.revision}`
  return (
    <ChatViewKitPieceEnv session={session} turnEnv={turnEnv}>
      {item.body.kind === 'approval' ? (
        <ApprovalCard key={key} item={{ ...item, body: item.body }} />
      ) : (
        <ChatQuestionCard key={key} item={{ ...item, body: item.body }} />
      )}
    </ChatViewKitPieceEnv>
  )
}
