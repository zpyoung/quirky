import { useCallback, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import type { ChatViewProps } from '@/components/chat-plugin/chat-view-contract'
import { useNativeChatImageRuntimeContext } from '@/components/native-chat/native-chat-image-runtime-context'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { useTabTitle } from '../chat/ChatView'
import { projectChatTurns } from '../chat/chat-turns'
import { useChatModelLabel } from '../chat/header/use-chat-model-label'
import { useChatEngineChoice } from '../chat/composer/use-chat-engine-choice'
import { useConsultTurnEnv } from '../chat/consult/use-consult-turn-env'
import { useChatReply } from '../chat/session/use-chat-reply'
import { chatHeaderStatus } from '../chat/header/chat-header-status'
import { useChatSubagentSheet } from '../chat/panels/use-chat-subagent-sheet'
import { useChatSessionWiring } from '../chat/session/use-chat-session-wiring'
import { workspaceImageReaderFor } from '../chat/session/workspace-image-reading'
import { useChatMarkdownWiring } from '../chat/turn/use-chat-markdown-wiring'
import { useChatViewTurnEnv } from '../chat/turn/use-chat-view-turn-env'
import type { ComposerHandle } from '../chat/composer/composer-types'
import { agentsAlongJournal } from './chat-view-turn-agents'

const NONE_ON_SCREEN: ReadonlySet<string> = new Set()

/**
 * Everything the kit's pieces draw from for one chat: the built-in Chat's session wiring, and what
 * its view derives from it.
 */
export function useChatViewKitSession(props: ChatViewProps) {
  const { tabId, sessionId, target, isVisible, isFocusedGroup, avatar } = props
  const rootRef = useRef<HTMLDivElement | null>(null)
  const composerRef = useRef<ComposerHandle>(null)
  const scroller = useRef<HTMLDivElement | null>(null)
  /** Set by the timeline, which holds the reader's place while a view pages back. */
  const holdPlace = useRef<(() => void) | null>(null)
  const wiring = useChatSessionWiring({ ...props, rootRef, composerRef })
  const { controller, agent, ownerWorktreeId } = wiring
  const hostId = executionHostIdForStructuredTarget(target)
  const childScope = JSON.stringify([hostId, sessionId, controller.epoch])
  const sheet = useChatSubagentSheet(
    childScope,
    controller.messages,
    controller.subagentRoster,
    controller.backgroundTasks.children
  )
  const markdown = useChatMarkdownWiring(tabId)
  const imageRuntimeContext = useNativeChatImageRuntimeContext(tabId)
  const readWorkspaceImage = useMemo(
    () => workspaceImageReaderFor(imageRuntimeContext),
    [imageRuntimeContext]
  )
  /** The subagents the timeline's Agents cards show, so the list can step aside. */
  const [agentIdsOnScreen, setAgentIdsOnScreen] = useState(NONE_ON_SCREEN)
  const tabTitle = useTabTitle(tabId)
  const agentName = structuredAgentLabel(agent, hostId)
  const engine = useChatEngineChoice({
    sessionId,
    agent,
    target,
    worktreeId: ownerWorktreeId ?? undefined,
    isVisible
  })
  const consultTurnEnv = useConsultTurnEnv({
    consult: wiring.consult,
    target,
    journalItems: controller.journalItems,
    worktreeId: ownerWorktreeId,
    tabId,
    chatLabel: tabTitle ?? wiring.agentLabel,
    leadLabel: wiring.agentLabel
  })
  const reply = useChatReply(wiring.paneKey, composerRef, rootRef)
  // Reply quotes into the kit's composer, so it is offered only while the view draws one.
  const [composers, setComposers] = useState(0)
  const countComposer = useCallback(() => {
    setComposers((held) => held + 1)
    return () => setComposers((held) => held - 1)
  }, [])
  const sharedTurnEnv = useChatViewTurnEnv(
    controller,
    {
      sessionId,
      target,
      markdown,
      onOpenPlan: undefined,
      onOpenVisual: undefined,
      workspaceRoot: imageRuntimeContext?.worktreePath ?? null,
      worktreeId: ownerWorktreeId,
      readWorkspaceImage,
      liveAgent: agent,
      ...(wiring.composerReady && !avatar && composers > 0 ? { onReply: reply.startReply } : {}),
      ...(wiring.peer || avatar ? {} : { consult: consultTurnEnv })
    },
    tabTitle
  )
  // Rewind, like fork, is offered only in the built-in Chat.
  const turnEnv = useMemo(
    () => ({ ...sharedTurnEnv, rewind: undefined, hostSentItemIds: undefined }),
    [sharedTurnEnv]
  )
  const modelLabel = useChatModelLabel(controller.optionSurface)
  const setTabCustomTitle = useAppStore((state) => state.setTabCustomTitle)
  const answered = useMemo(
    () =>
      projectChatTurns(controller.journalItems, { sessionAgent: agent }).some(
        (turn) => turn.user !== null
      ),
    [agent, controller.journalItems]
  )
  const agentAt = useMemo(
    () => agentsAlongJournal(controller.journalItems, agent),
    [agent, controller.journalItems]
  )
  const status = chatHeaderStatus({
    isWorking: controller.isWorking,
    workingStartedAt: controller.workingStartedAt,
    waiting: controller.prompts.length > 0,
    answered,
    roster: controller.subagentRoster
  })
  return {
    wiring,
    sessionId,
    target,
    tabId,
    isVisible,
    isFocusedGroup,
    avatar,
    /** What the composer and `send` route consults through; the avatar's chat takes none. */
    consult: avatar ? undefined : wiring.consult,
    rootRef,
    composerRef,
    scroller,
    holdPlace,
    engine,
    reply,
    countComposer,
    hostId,
    childScope,
    sheet,
    markdown,
    agentIdsOnScreen,
    setAgentIdsOnScreen,
    agentAt,
    turnEnv,
    header: {
      title: tabTitle ?? agentName,
      agentName,
      modelLabel,
      status,
      onRename:
        tabTitle !== undefined ? (title: string) => setTabCustomTitle(tabId, title) : undefined
    }
  }
}

export type ChatViewKitSession = ReturnType<typeof useChatViewKitSession>
