import { useCallback, useMemo } from 'react'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import { useSwitchableHarnesses } from '@/runtime/use-switchable-harnesses'
import { AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import type {
  StructuredPromptItem,
  useStructuredAgentSession
} from '../../native-chat/use-structured-agent-session'
import { useViewReplySurface } from '../panels/view-reply/use-view-reply-surface'
import type { ChatTurnEnv } from './chat-turn-env'
import { useChatCapture } from './use-chat-capture'
import { hostSentItemIds } from '../../../../../shared/avatar/avatar-host-note'

type Controller = ReturnType<typeof useStructuredAgentSession>

type Supplied = Omit<
  ChatTurnEnv,
  | 'roster'
  | 'rewind'
  | 'answerableAskIds'
  | 'respond'
  | 'cancelAsk'
  | 'stopTurn'
  | 'isWorking'
  | 'onSendComments'
  | 'hostServesV1ChatMethods'
  | 'harnessCapabilities'
  | 'hostSentItemIds'
  | 'capture'
  | 'viewReplies'
>

/** What a transcript's rows act through, built from the chat's session and what its mount adds. */
export function useChatViewTurnEnv(
  controller: Pick<
    Controller,
    | 'prompts'
    | 'send'
    | 'respond'
    | 'cancel'
    | 'turnId'
    | 'isWorking'
    | 'rewind'
    | 'subagentRoster'
    | 'submissions'
    | 'publishedQueuedMessages'
    | 'fence'
  >,
  supplied: Supplied,
  chatName: string | undefined
): ChatTurnEnv {
  const { prompts, send, respond, cancel, turnId, isWorking, rewind, subagentRoster, submissions } =
    controller
  const {
    sessionId,
    target,
    markdown,
    onOpenPlan,
    onOpenVisual,
    workspaceRoot,
    worktreeId,
    readWorkspaceImage,
    watchAgentsCard,
    fork,
    liveAgent,
    onForked,
    onReply,
    consult,
    newestChangesTurnId
  } = supplied
  const hostServesV1ChatMethods = useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY
  )
  const harnesses = useSwitchableHarnesses(target)
  const harnessCapabilities = useCallback(
    (harnessAgent: string) =>
      harnesses.find((harness) => harness.agent === harnessAgent)?.capabilities ?? null,
    [harnesses]
  )
  const viewReplies = useViewReplySurface({
    target,
    sessionId,
    fence: controller.fence,
    submissions,
    queuedCards: controller.publishedQueuedMessages
  })
  const answerableAskIds = useMemo(() => new Set(prompts.map((prompt) => prompt.itemId)), [prompts])
  const capture = useChatCapture({ sessionId, target, worktreeId, chatName })
  const hostSent = useMemo(() => hostSentItemIds(submissions), [submissions])
  return useMemo<ChatTurnEnv>(
    () => ({
      sessionId,
      target,
      roster: subagentRoster,
      rewind: rewind.surface,
      answerableAskIds,
      hostSentItemIds: hostSent,
      respond,
      cancelAsk: (item: StructuredPromptItem) => {
        void cancel(turnId ?? undefined, { itemId: item.itemId, expectedRevision: item.revision })
      },
      stopTurn: () => {
        void cancel(turnId ?? undefined)
      },
      isWorking,
      markdown,
      onOpenPlan,
      onOpenVisual,
      onSendComments: (text) => send(text) !== false,
      workspaceRoot,
      worktreeId,
      readWorkspaceImage,
      viewReplies,
      hostServesV1ChatMethods,
      watchAgentsCard,
      fork,
      liveAgent,
      harnessCapabilities,
      onForked,
      onReply,
      capture,
      consult,
      newestChangesTurnId
    }),
    [
      capture,
      liveAgent,
      consult,
      newestChangesTurnId,
      watchAgentsCard,
      answerableAskIds,
      hostSent,
      cancel,
      harnessCapabilities,
      fork,
      hostServesV1ChatMethods,
      isWorking,
      markdown,
      onForked,
      onReply,
      onOpenPlan,
      onOpenVisual,
      respond,
      rewind.surface,
      readWorkspaceImage,
      send,
      sessionId,
      subagentRoster,
      target,
      turnId,
      viewReplies,
      workspaceRoot,
      worktreeId
    ]
  )
}
