import { useCallback, useMemo } from 'react'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import { useSwitchableHarnesses } from '@/runtime/use-switchable-harnesses'
import { AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import type {
  StructuredPromptItem,
  useStructuredAgentSession
} from '../../native-chat/use-structured-agent-session'
import type { ChatTurnEnv } from './chat-turn-env'

type Controller = ReturnType<typeof useStructuredAgentSession>

type Supplied = Omit<
  ChatTurnEnv,
  | 'roster'
  | 'rewind'
  | 'answerableAskIds'
  | 'respond'
  | 'cancelAsk'
  | 'stopTurn'
  | 'onSendComments'
  | 'hostServesV1ChatMethods'
  | 'harnessCapabilities'
>

/** What a transcript's rows act through, built from the chat's session and what its mount adds. */
export function useChatViewTurnEnv(
  controller: Pick<
    Controller,
    'prompts' | 'send' | 'respond' | 'cancel' | 'turnId' | 'rewind' | 'subagentRoster'
  >,
  supplied: Supplied
): ChatTurnEnv {
  const { prompts, send, respond, cancel, turnId, rewind, subagentRoster } = controller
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
    consult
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
  const answerableAskIds = useMemo(() => new Set(prompts.map((prompt) => prompt.itemId)), [prompts])
  return useMemo<ChatTurnEnv>(
    () => ({
      sessionId,
      target,
      roster: subagentRoster,
      rewind: rewind.surface,
      answerableAskIds,
      respond,
      cancelAsk: (item: StructuredPromptItem) => {
        void cancel(turnId ?? undefined, { itemId: item.itemId, expectedRevision: item.revision })
      },
      stopTurn: () => {
        void cancel(turnId ?? undefined)
      },
      markdown,
      onOpenPlan,
      onOpenVisual,
      onSendComments: (text) => send(text) !== false,
      workspaceRoot,
      worktreeId,
      readWorkspaceImage,
      hostServesV1ChatMethods,
      watchAgentsCard,
      fork,
      liveAgent,
      harnessCapabilities,
      onForked,
      onReply,
      consult
    }),
    [
      liveAgent,
      consult,
      watchAgentsCard,
      answerableAskIds,
      cancel,
      harnessCapabilities,
      fork,
      hostServesV1ChatMethods,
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
      workspaceRoot,
      worktreeId
    ]
  )
}
