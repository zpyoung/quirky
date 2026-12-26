import { useMemo, useRef, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import type { AgentType } from '../../../../shared/agent-status-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { listsTurnFiles } from '../../../../shared/turn-changes-review'
import type { useStructuredAgentSession } from '../native-chat/use-structured-agent-session'
import type { WorkspaceImage } from './panels/view-render/view-runtime'
import { chatHeaderStatus } from './header/chat-header-status'
import { ChatSessionHeader } from './header/ChatSessionHeader'
import { useChatModelLabel } from './header/use-chat-model-label'
import {
  WorkflowEnvContext,
  type WorkflowEnv,
  type WorkflowEnvInput
} from './workflows/workflow-env'
import { WorkflowChip } from './workflows/WorkflowControls'
import { WorkflowTranscriptFooter } from './workflows/WorkflowControls'
import { projectChatTurns } from './chat-turns'
import { ChatQuestionBand } from './turn/AskRow'
import { ChatTurnEnvContext, type ConsultTurnEnv } from './turn/chat-turn-env'
import { useChatViewTurnEnv } from './turn/use-chat-view-turn-env'
import { ChatTranscript } from './ChatTranscript'
import { useChatTranscriptScroll } from './use-chat-transcript-scroll'
import { AgentDock } from './panels/AgentDock'
import { ChatSubagentSheet } from './panels/ChatSubagentSheet'
import { ChatSubagentDetailsContext } from './panels/chat-subagent-details-context'
import { useChatSubagentSheet } from './panels/use-chat-subagent-sheet'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { ChatTurnList } from './turn/ChatTurnList'
import { ChatMediaGalleryProvider } from './ChatMediaGallery'
import { attachmentPairingRevision } from './chat-attachment-reader'
import { useAgentsCardsOnScreen } from './turn/use-agents-cards-on-screen'
import { useChatMarkdownWiring } from './turn/use-chat-markdown-wiring'
import { interleaveAvatarFeed, type AvatarFeed } from '../avatar/blocks/avatar-block-feed'
import { AvatarChatContext } from '../avatar/blocks/avatar-chat-context'
import type { ChatForkActions } from './session/use-chat-fork'
import type { ChatReplyTarget } from './turn/ChatReply'
import './chat-view.css'

export type ChatViewController = ReturnType<typeof useStructuredAgentSession>

export type ChatViewProps = {
  controller: ChatViewController
  sessionId: string
  agent: AgentType
  target: RuntimeClientTarget
  composer?: ReactNode
  planPanel?: ReactNode
  visualPanel?: ReactNode
  /** The workflow this chat holds, which its cards, panel and header read. */
  workflow?: WorkflowEnvInput
  workflowPanel?: ReactNode
  /** Shown in place of the transcript column: the UX review or the spec review. */
  reviewView?: ReactNode
  /** Drawn in the transcript while it has no turns, such as a new workflow awaiting its idea. */
  emptyState?: ReactNode
  /** Drawn in place of the chat's own header, such as the avatar pane's. */
  header?: ReactNode
  /** Drawn between the transcript and the composer, such as the avatar's screen-context chip. */
  aboveComposer?: ReactNode
  /** Names the chat in its header while it holds no workflow yet. */
  headerTitle?: string
  onOpenWorkflowPanel?(): void
  backgroundTasks?: ReactNode
  findBar?: ReactNode
  onOpenPlan?(version: number): void
  onOpenVisual?(viewId: string): void
  /** A fork made a new chat; `agent` is the harness it runs on when that is not the chat's own. */
  onForked?(sessionId: string, agent?: string): void
  /** Known to be nobody's peer: what a peer goes on with is up to the chat it works for. */
  canStartFresh?: boolean
  fork?: ChatForkActions
  onReply?: (reply: ChatReplyTarget) => void
  /** The workspace folder and image reader inline visuals use for their workspace images. */
  workspaceRoot?: string | null
  /** The workspace that owns the chat, which inline visual links and previews route through. */
  worktreeId?: string | null
  readWorkspaceImage?: (relativePath: string) => Promise<WorkspaceImage>
  /** The chat's consult and debate actions, which its peer cards, rounds and Open markers use. */
  consult?: ConsultTurnEnv
  /** The agent-session tab showing this chat. It names the workspace links and files resolve in
   *  and the tab whose title Rename edits; without it both are off and the title is read-only. */
  tabId?: string
  /** The avatar's own chat: its log and rules draw rows among the turns, and claim markers in its
   *  prose draw chips. Absent in every other chat. */
  avatarFeed?: AvatarFeed
}

/** The title the chat's tab shows, or undefined where no tab names it. */
export function useTabTitle(tabId: string | undefined): string | undefined {
  return useAppStore((state) => {
    if (tabId === undefined) {
      return undefined
    }
    for (const tabs of Object.values(state.unifiedTabsByWorktree)) {
      const tab = tabs.find((entry) => entry.id === tabId && entry.contentType === 'agent-session')
      if (tab) {
        return tab.customLabel?.trim() || tab.generatedLabel?.trim() || tab.label
      }
    }
    return undefined
  })
}

/**
 * The structured chat: header, the turns, the running-agents dock, and slots for the panels,
 * background tasks, find bar and composer, which the mount supplies. It draws what `controller`
 * holds and sends nothing itself beyond answers to asks and the comments a Changes card hands back.
 */
export function ChatView({
  controller,
  sessionId,
  agent,
  target,
  composer,
  planPanel,
  visualPanel,
  workflow,
  workflowPanel,
  reviewView,
  emptyState,
  header,
  aboveComposer,
  headerTitle,
  onOpenWorkflowPanel,
  backgroundTasks,
  findBar,
  onOpenPlan,
  onOpenVisual,
  onForked,
  canStartFresh = false,
  fork,
  onReply,
  workspaceRoot,
  worktreeId,
  readWorkspaceImage,
  consult,
  tabId,
  avatarFeed
}: ChatViewProps): React.JSX.Element {
  const { journalItems, prompts, subagentRoster } = controller
  const hostId = executionHostIdForStructuredTarget(target)
  const childScope = JSON.stringify([hostId, sessionId, controller.epoch])
  const subagents = useChatSubagentSheet(
    childScope,
    controller.messages,
    subagentRoster,
    controller.backgroundTasks.children
  )
  const hasAvatarFeed = avatarFeed !== undefined
  const avatarStateRead = avatarFeed?.state ?? null
  const avatarRulesRead = avatarFeed?.rules ?? null
  const avatarLog = avatarFeed?.log
  const avatarState = useMemo(
    () =>
      hasAvatarFeed
        ? { state: avatarStateRead, rules: avatarRulesRead, log: avatarLog ?? [] }
        : undefined,
    [hasAvatarFeed, avatarStateRead, avatarRulesRead, avatarLog]
  )
  const turns = useMemo(() => {
    const projected = projectChatTurns(journalItems, { sessionAgent: agent })
    return avatarState !== undefined
      ? interleaveAvatarFeed(projected, avatarState, journalItems)
      : projected
  }, [journalItems, agent, avatarState])
  const modelLabel = useChatModelLabel(controller.optionSurface)
  const markdown = useChatMarkdownWiring(tabId)
  const workflowEnv = useMemo<WorkflowEnv | null>(
    () => (workflow ? { ...workflow, markdown } : null),
    [workflow, markdown]
  )
  const workflowState = workflow?.state ?? null
  const setTabCustomTitle = useAppStore((state) => state.setTabCustomTitle)
  const agentName = structuredAgentLabel(agent, hostId)
  const tabTitle = useTabTitle(tabId)

  const scroller = useRef<HTMLDivElement | null>(null)
  const agentsCards = useAgentsCardsOnScreen(scroller)

  const newestChangesTurnId = useMemo(() => {
    const newest = journalItems.findLast(
      ({ body }) => body.kind === 'turn-changes' && listsTurnFiles(body)
    )
    return newest?.body.kind === 'turn-changes' ? newest.body.turnId : null
  }, [journalItems])
  const env = useChatViewTurnEnv(
    controller,
    {
      sessionId,
      target,
      markdown,
      onOpenPlan,
      onOpenVisual,
      workspaceRoot,
      worktreeId,
      readWorkspaceImage,
      watchAgentsCard: agentsCards.watch,
      fork,
      liveAgent: agent,
      onForked,
      onReply,
      consult,
      newestChangesTurnId
    },
    headerTitle ?? tabTitle
  )

  const status = chatHeaderStatus({
    isWorking: controller.isWorking,
    workingStartedAt: controller.workingStartedAt,
    waiting: prompts.length > 0,
    answered: turns.some((turn) => turn.user !== null),
    roster: subagentRoster
  })

  const scroll = useChatTranscriptScroll({
    scroller,
    sessionId,
    status: controller.status,
    journalItems,
    olderHistoryGeneration: controller.olderHistoryGeneration,
    loadOlder: controller.loadOlder
  })

  const view = (
    <AvatarChatContext.Provider value={avatarFeed ?? null}>
      <ChatTurnEnvContext.Provider value={env}>
        <WorkflowEnvContext.Provider value={workflowEnv}>
          <div
            data-chat-view=""
            ref={subagents.setPane}
            tabIndex={-1}
            className="relative isolate flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-chat-canvas text-chat-foreground outline-none"
          >
            <ChatSubagentDetailsContext.Provider value={subagents.context}>
              <div className="contents" inert={subagents.entry !== undefined}>
                {header ?? (
                  <ChatSessionHeader
                    title={
                      workflowState ? workflowState.title : (headerTitle ?? tabTitle ?? agentName)
                    }
                    agentLabel={agentName}
                    modelLabel={modelLabel}
                    status={status}
                    contextUsage={controller.contextUsage}
                    journalItems={journalItems}
                    journalEpoch={controller.epoch}
                    sessionAgent={agent}
                    target={target}
                    sessionId={sessionId}
                    forkAvailable={env.hostServesV1ChatMethods}
                    canStartFresh={canStartFresh}
                    onRename={
                      tabId !== undefined && tabTitle !== undefined && workflowState === null
                        ? (title) => setTabCustomTitle(tabId, title)
                        : undefined
                    }
                    onForked={onForked}
                    {...(workflowState
                      ? {
                          workflowChip: (
                            <WorkflowChip
                              {...(workflowPanel || !onOpenWorkflowPanel
                                ? {}
                                : { onOpenPanel: onOpenWorkflowPanel })}
                            />
                          )
                        }
                      : {})}
                  />
                )}
                <div className="flex min-h-0 flex-1">
                  <div
                    className={cn(
                      'flex min-h-0 min-w-0 flex-1 flex-col',
                      reviewView ? 'hidden' : undefined
                    )}
                  >
                    <ChatTranscript
                      scroller={scroller}
                      column={scroll.column}
                      onScroll={scroll.onScroll}
                      findBar={findBar}
                      hasOlder={controller.hasOlder}
                      loadingOlder={controller.loadingOlder}
                      onLoadOlder={scroll.loadOlder}
                      failed={controller.status === 'error'}
                    >
                      <ChatTurnList turns={turns} isWorking={controller.isWorking} />
                      {turns.length === 0 ? emptyState : null}
                      <WorkflowTranscriptFooter />
                    </ChatTranscript>
                    {backgroundTasks}
                    <AgentDock
                      key={childScope}
                      roster={subagentRoster}
                      agentIdsOnScreen={agentsCards.agentIdsOnScreen}
                    />
                    {aboveComposer ? (
                      <div className="mx-auto flex w-full max-w-(--chat-content-max-width) px-3 pt-2 sm:px-4">
                        {aboveComposer}
                      </div>
                    ) : null}
                    <ChatQuestionBand prompts={prompts} />
                    {composer}
                  </div>
                  {reviewView}
                  {reviewView ? null : planPanel}
                  {reviewView ? null : visualPanel}
                  {reviewView ? null : workflowPanel}
                </div>
              </div>
              {subagents.pane && (
                <ChatSubagentSheet
                  container={subagents.pane}
                  entry={subagents.entry}
                  entries={subagents.entries}
                  details={
                    subagents.entry ? subagents.context.details.get(subagents.entry.id) : undefined
                  }
                  onSelect={subagents.select}
                  onClose={subagents.close}
                  onRestoreFocus={subagents.restoreFocus}
                  markdown={markdown}
                  waiting={prompts.length > 0}
                  hasOlder={controller.hasOlder}
                  loadingOlder={controller.loadingOlder}
                  onLoadOlder={scroll.loadOlder}
                />
              )}
            </ChatSubagentDetailsContext.Provider>
          </div>
        </WorkflowEnvContext.Provider>
      </ChatTurnEnvContext.Provider>
    </AvatarChatContext.Provider>
  )
  return (
    <ChatMediaGalleryProvider key={`${childScope}:${attachmentPairingRevision(target) ?? ''}`}>
      {view}
    </ChatMediaGalleryProvider>
  )
}
