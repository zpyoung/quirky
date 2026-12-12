import type { NativeChatTaskPrompt } from '../../../src/shared/native-chat-task-roster'
import { selectAgentSessionCurrentRequests } from '../../../src/shared/agent-session-current-requests'
import { isActionableStructuredAgentSessionPrompt } from '../../../src/shared/structured-agent-session-live-turn'
import type { StructuredAgentSessionState } from '../../../src/shared/structured-agent-session-reducer'
import {
  pendingStructuredApproval,
  pendingStructuredQuestion,
  type StructuredApprovalItem,
  type StructuredQuestionItem
} from './mobile-structured-agent-prompts'

type PromptState = Pick<
  StructuredAgentSessionState,
  'items' | 'currentRequests' | 'actionablePromptIds'
>

/** The approval a person can answer: pending, and named by the host as waiting when it names them
 *  (`isActionableStructuredAgentSessionPrompt`): one an agent that ended raised is not. The one
 *  named `preferredId` when it is answerable, else the first. */
export function actionableStructuredApproval(
  state: PromptState,
  preferredId: string | null = null
): StructuredApprovalItem | null {
  return preferred(
    selectAgentSessionCurrentRequests(state).filter(
      (item): item is StructuredApprovalItem =>
        pendingStructuredApproval(item) &&
        isActionableStructuredAgentSessionPrompt(item.itemId, state.actionablePromptIds)
    ),
    preferredId
  )
}

/** The question a person can answer, by the same rules. */
export function actionableStructuredQuestion(
  state: PromptState,
  preferredId: string | null = null
): StructuredQuestionItem | null {
  return preferred(
    selectAgentSessionCurrentRequests(state).filter(
      (item): item is StructuredQuestionItem =>
        pendingStructuredQuestion(item) &&
        isActionableStructuredAgentSessionPrompt(item.itemId, state.actionablePromptIds)
    ),
    preferredId
  )
}

function preferred<T extends { itemId: string }>(
  prompts: readonly T[],
  preferredId: string | null
): T | null {
  return prompts.find((prompt) => prompt.itemId === preferredId) ?? prompts[0] ?? null
}

/** Pending agent prompts the host still accepts answers for, in journal order. */
export function actionableTaskPrompts(
  items: PromptState['items'],
  actionablePromptIds: PromptState['actionablePromptIds']
): NativeChatTaskPrompt[] {
  return items.flatMap((item): NativeChatTaskPrompt[] =>
    (pendingStructuredApproval(item) || pendingStructuredQuestion(item)) &&
    item.agentId !== undefined &&
    isActionableStructuredAgentSessionPrompt(item.itemId, actionablePromptIds)
      ? [{ promptId: item.itemId, taskId: item.agentId }]
      : []
  )
}
