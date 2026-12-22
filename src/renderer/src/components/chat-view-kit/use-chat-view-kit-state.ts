import { useMemo, useRef } from 'react'
import { newestStructuredAgentSessionTurnBySequence } from '../../../../shared/structured-agent-session-live-turn'
import type {
  ChatSendResult,
  ChatViewAnswer,
  QueuedChatMessage
} from '../../../../packages/plugin-sdk/chat-view'
import { chatViewItems } from './chat-view-items'
import { chatViewAgentData } from './chat-view-agent-data'
import { chatViewPromptResponse, chatViewRequest } from './chat-view-requests'
import { chatViewSubagents } from './chat-view-subagents'
import type { ChatViewKitState } from './chat-view-kit-store'
import type { ChatViewKitSession } from './use-chat-view-kit-session'
import { useChatViewOptions } from './use-chat-view-options'
import { useChatViewSend } from './use-chat-view-send'
import { useStableCallback } from './use-stable-callback'
import { sameJson, sameList, useStableByContent } from './use-stable-by-content'

function startedByAgent(controller: ChatViewKitSession['wiring']['controller']): boolean {
  const newest =
    controller.latestTurn === undefined
      ? newestStructuredAgentSessionTurnBySequence(controller.journalItems)
      : (controller.latestTurn?.turn ?? null)
  // Working before its record arrives, the newest record is still the turn before.
  const current = controller.isWorking ? newest?.turnId === controller.turnId : true
  return current && newest?.startedBy === 'agent'
}

/**
 * The hooks' data, one slice per hook. A slice keeps its identity while its data is unchanged, so a
 * view doesn't redraw for every frame of a long answer.
 */
export function useChatViewKitState(session: ChatViewKitSession): ChatViewKitState {
  const { wiring, sessionId, target, holdPlace, sheet } = session
  const { controller } = wiring

  const items = useStableByContent(
    useMemo(() => chatViewItems(controller.journalItems), [controller.journalItems]),
    sameList
  )
  const loadOlder = useStableCallback(async (): Promise<void> => {
    if (controller.hasOlder) {
      holdPlace.current?.()
      await controller.loadOlder()
    }
  })
  const itemsSlice = useMemo(
    () => ({ items, hasOlder: controller.hasOlder, loadOlder }),
    [items, controller.hasOlder, loadOlder]
  )

  const stop = useStableCallback(async (): Promise<void> => {
    // Only a chat that shows its composer shows Stop.
    if (wiring.composerOffered) {
      wiring.stopControls.composer.onStop?.()
    }
  })
  const turnState = controller.isWorking
    ? 'working'
    : controller.prompts.length > 0
      ? 'waiting'
      : 'idle'
  const agentStarted = startedByAgent(controller)
  const turn = useMemo(
    () => ({ state: turnState, startedByAgent: agentStarted, stop }) as const,
    [turnState, agentStarted, stop]
  )

  const sendText = useChatViewSend(session)
  const send = useStableCallback((text: string): Promise<ChatSendResult> => sendText(text))
  const queued = useStableByContent<QueuedChatMessage[]>(
    wiring.queue.cards.map((card) => ({ id: card.messageId, text: card.text })),
    sameJson
  )
  const sendSlice = useMemo(() => ({ send, queued }), [send, queued])

  const requests = useStableByContent(controller.prompts.map(chatViewRequest), sameList)
  const answering = useRef(new Set<string>())
  const answer = useStableCallback(async (id: string, given: ChatViewAnswer): Promise<void> => {
    const prompt = controller.prompts.find((candidate) => candidate.itemId === id)
    const response = prompt ? chatViewPromptResponse(prompt, given) : null
    const key = prompt ? `${prompt.itemId}:${prompt.revision}` : ''
    if (!prompt || !response || answering.current.has(key)) {
      return
    }
    answering.current.add(key)
    try {
      await controller.respond(prompt, response)
    } finally {
      answering.current.delete(key)
    }
  })
  const requestsSlice = useMemo(() => ({ requests, answer }), [requests, answer])

  const options = useChatViewOptions(session)

  const subagents = useStableByContent(
    chatViewSubagents(controller.subagentRoster, sheet.context.details),
    sameJson
  )
  const agentData = useStableByContent(
    useMemo(() => chatViewAgentData(controller.agentData), [controller.agentData]),
    sameList
  )
  const chat = useMemo(() => ({ sessionId, target }), [sessionId, target])

  return {
    items: itemsSlice,
    turn,
    send: sendSlice,
    requests: requestsSlice,
    options,
    subagents,
    agentData,
    chat,
    session
  }
}
