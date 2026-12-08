import { isTerminalAskStatus } from '../../../src/shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskAnswers } from '../../../src/shared/fork-ask-question-tool/ask-answer-envelope'
import { isStructuredAgentSessionPaneKey } from '../../../src/shared/structured-agent-session-projection'
import type { AskRegistryState, MobileAsk } from '../ask/ask-registry-state'
import { askAnswerRun } from '../ask/mobile-ask-operations'
import type { RpcClient } from '../transport/rpc-client'

const AVATAR_FLOOR_QUESTION_ID = 'allow'
const AVATAR_FLOOR_QUESTION_HEADER = 'The avatar needs you'

/** How a pending ask from a host without the ledger can be answered from the phone. */
export type OlderHostAskReply =
  | { kind: 'options'; questionId: string; options: readonly { value: string; label: string }[] }
  | { kind: 'confirm'; questionId: string }
  /** More than one question, or one with a free-form answer: answered in the workspace itself. */
  | { kind: 'workspace' }

/** A pending ask read from the ask stream of a host that has no Needs you ledger. */
export type OlderHostAsk = {
  askId: string
  hostId: string
  worktreeId: string | null
  paneKey: string | null
  header: string | null
  question: string
  /** Epoch ms the ask registered, or null from a host that sends no registration time. */
  waitStartAt: number | null
  reply: OlderHostAskReply
}

function replyFor(ask: MobileAsk): OlderHostAskReply {
  const [question, ...rest] = ask.spec.questions
  if (!question || rest.length > 0) {
    return { kind: 'workspace' }
  }
  if (question.type === 'select') {
    return {
      kind: 'options',
      questionId: question.id,
      options: question.options.map((option) => ({ value: option.value, label: option.label }))
    }
  }
  return question.type === 'confirm'
    ? { kind: 'confirm', questionId: question.id }
    : { kind: 'workspace' }
}

/**
 * Whether an ask is one the avatar's floor is holding, which the Avatar tab shows as its own card.
 * The ask stream carries no request id to read the `avatar-floor-` prefix from, so this matches
 * what the floor registers: a lone confirm on a chat-session pane under the avatar's header.
 */
export function isAvatarFloorHoldAsk(ask: MobileAsk): boolean {
  const [question, ...rest] = ask.spec.questions
  return (
    ask.paneKey !== null &&
    isStructuredAgentSessionPaneKey(ask.paneKey) &&
    rest.length === 0 &&
    question?.type === 'confirm' &&
    question.id === AVATAR_FLOOR_QUESTION_ID &&
    question.header === AVATAR_FLOOR_QUESTION_HEADER
  )
}

/**
 * The host's asks still waiting on you, oldest first, minus the avatar's floor holds. Pending asks
 * are what an older host can show.
 */
export function olderHostAsks(hostId: string, state: AskRegistryState): OlderHostAsk[] {
  return [...state.asks.values()]
    .filter((ask) => !isTerminalAskStatus(ask.status) && !isAvatarFloorHoldAsk(ask))
    .sort((a, b) => a.arrival - b.arrival)
    .map((ask) => {
      const [question] = ask.spec.questions
      const registeredAt = ask.createdAt === null ? Number.NaN : Date.parse(ask.createdAt)
      return {
        askId: ask.askId,
        hostId,
        worktreeId: ask.worktreeId,
        paneKey: ask.paneKey,
        header: question?.header ?? null,
        question: question?.question ?? 'A question is waiting',
        waitStartAt: Number.isNaN(registeredAt) ? null : registeredAt,
        reply: replyFor(ask)
      }
    })
}

export type OlderHostAskAnswerOutcome = { kind: 'answered' } | { kind: 'failed'; message: string }

/** Your answer to an older host's ask; `committed: false` means it was settled before this arrived. */
export async function answerOlderHostAsk(
  client: RpcClient,
  ask: OlderHostAsk,
  value: string | boolean
): Promise<OlderHostAskAnswerOutcome> {
  if (ask.reply.kind === 'workspace') {
    return { kind: 'failed', message: 'Answer this in its workspace.' }
  }
  const { questionId } = ask.reply
  const answers: AskAnswers =
    ask.reply.kind === 'options'
      ? {
          [questionId]: {
            value: String(value),
            label: ask.reply.options.find((option) => option.value === value)?.label,
            source: 'option'
          }
        }
      : { [questionId]: { value: value === true, source: 'input' } }
  try {
    askAnswerRun.interpret(
      await askAnswerRun.request(client, { askId: ask.askId, answers, skipped: [] })
    )
    return { kind: 'answered' }
  } catch (error) {
    return {
      kind: 'failed',
      message: error instanceof Error && error.message ? error.message : 'Could not reach the host.'
    }
  }
}
