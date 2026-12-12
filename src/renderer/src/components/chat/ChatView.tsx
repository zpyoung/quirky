import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { useSwitchableHarnesses } from '@/runtime/use-switchable-harnesses'
import { AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import type { AgentType } from '../../../../shared/agent-status-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { nativeChatTaskStrip } from '../../../../shared/native-chat-task-roster'
import type {
  StructuredPromptItem,
  useStructuredAgentSession
} from '../native-chat/use-structured-agent-session'
import type { WorkspaceImage } from './panels/view-render/view-runtime'
import { ChatHeader, type ChatHeaderStatus } from './header/ChatHeader'
import {
  interleaveDecisionBatches,
  interleaveLiaisonSettlements,
  interleaveWorkstreamActivity,
  workstreamForLiaisonSession,
  workstreamForOrchestratorSession
} from '../fork-workstreams/workstream-activity-interleave'
import { useChatModelLabel } from './header/use-chat-model-label'
import {
  BrainstormEnvContext,
  type BrainstormEnv,
  type BrainstormEnvInput
} from './brainstorm/brainstorm-env'
import { BrainstormReadOnlyChip } from './brainstorm/BrainstormReadOnlyChip'
import { BrainstormTranscriptFooter } from './brainstorm/BrainstormTranscriptFooter'
import { planApprovalIds, projectChatTurns } from './chat-turns'
import {
  ChatTaskRosterContext,
  focusChatPrompt,
  useChatTaskRoster,
  type ChatTaskReveal,
  type ChatTaskRosterEnv
} from './chat-task-roster'
import { ChatQuestionBand } from './turn/AskRow'
import { ChatTurnEnvContext, type ChatTurnEnv, type ConsultTurnEnv } from './turn/chat-turn-env'
import { AgentDock } from './panels/AgentDock'
import { ChatSubagentSheet } from './panels/ChatSubagentSheet'
import { ChatSubagentDetailsContext } from './panels/chat-subagent-details-context'
import { useChatSubagentSheet } from './panels/use-chat-subagent-sheet'
import { useChatWorkstreamWorkers } from './panels/use-chat-workstream-workers'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { ChatTurnList } from './turn/ChatTurnList'
import { useChatReadPosition } from './use-chat-read-position'
import { ChatMediaGalleryProvider } from './ChatMediaGallery'
import { attachmentPairingRevision } from './chat-attachment-reader'
import { useAgentsCardsOnScreen } from './turn/use-agents-cards-on-screen'
import { useChatMarkdownWiring } from './turn/use-chat-markdown-wiring'
import { interleaveAvatarFeed, type AvatarFeed } from '../avatar/blocks/avatar-block-feed'
import { AvatarChatContext } from '../avatar/blocks/avatar-chat-context'
import type { ChatForkActions } from './session/use-chat-fork'
import type { ChatReplyTarget } from './turn/ChatReply'
import {
  CHAT_APPEARANCE_CLASS,
  ChatAppearanceContext,
  useChatAppearanceStyle
} from './chat-appearance-style'
import './chat-view.css'

export type ChatViewController = ReturnType<typeof useStructuredAgentSession>

const NEAR_BOTTOM_PX = 64

export type ChatViewProps = {
  controller: ChatViewController
  sessionId: string
  agent: AgentType
  target: RuntimeClientTarget
  composer?: ReactNode
  planPanel?: ReactNode
  visualPanel?: ReactNode
  /** The brainstorm this chat holds, which its cards, panel and header read. */
  brainstorm?: BrainstormEnvInput
  brainstormPanel?: ReactNode
  /** Shown in place of the transcript column: the UX review or the spec review. */
  reviewView?: ReactNode
  /** Drawn in the transcript while it has no turns, such as a new brainstorm awaiting its idea. */
  emptyState?: ReactNode
  /** Drawn in place of the chat's own header, such as the avatar pane's. */
  header?: ReactNode
  /** Drawn between the transcript and the composer, such as the avatar's screen-context chip. */
  aboveComposer?: ReactNode
  /** Names the chat in its header while it holds no brainstorm yet. */
  headerTitle?: string
  onOpenBrainstormPanel?(): void
  backgroundTasks?: ReactNode
  findBar?: ReactNode
  onOpenPlan?(version: number): void
  onOpenVisual?(viewId: string): void
  /** A fork made a new chat; `agent` is the harness it runs on when that is not the chat's own. */
  onForked?(sessionId: string, agent?: string): void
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
  brainstorm,
  brainstormPanel,
  reviewView,
  emptyState,
  header,
  aboveComposer,
  headerTitle,
  onOpenBrainstormPanel,
  backgroundTasks,
  findBar,
  onOpenPlan,
  onOpenVisual,
  onForked,
  fork,
  onReply,
  workspaceRoot,
  worktreeId,
  readWorkspaceImage,
  consult,
  tabId,
  avatarFeed
}: ChatViewProps): React.JSX.Element {
  const { journalItems, prompts, send, respond, cancel, turnId, rewind, subagentRoster } =
    controller
  const orchestratedWorkstream = useAppStore((state) =>
    workstreamForOrchestratorSession(state.workstreamsById, sessionId)
  )
  const hostId = executionHostIdForStructuredTarget(target)
  const workers = useChatWorkstreamWorkers(orchestratedWorkstream, hostId)
  const childScope = JSON.stringify([hostId, sessionId, controller.epoch])
  const subagents = useChatSubagentSheet(
    childScope,
    controller.messages,
    subagentRoster,
    controller.backgroundTasks.children
  )
  const workstreamActivity = orchestratedWorkstream?.activity
  const liaisonWorkstreamId = useAppStore(
    (state) => workstreamForLiaisonSession(state.workstreamsById, sessionId)?.id
  )
  const liaisonDecisions = useAppStore((state) =>
    liaisonWorkstreamId ? state.workstreamsById[liaisonWorkstreamId]?.decisions : undefined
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
    const withActivity = workstreamActivity
      ? interleaveWorkstreamActivity(projected, workstreamActivity, journalItems)
      : projected
    if (avatarState !== undefined) {
      return interleaveAvatarFeed(withActivity, avatarState, journalItems)
    }
    return liaisonWorkstreamId && liaisonDecisions
      ? interleaveLiaisonSettlements(
          interleaveDecisionBatches(
            withActivity,
            liaisonWorkstreamId,
            liaisonDecisions,
            journalItems
          ),
          liaisonWorkstreamId,
          liaisonDecisions,
          journalItems
        )
      : withActivity
  }, [journalItems, agent, workstreamActivity, liaisonWorkstreamId, liaisonDecisions, avatarState])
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
  const modelLabel = useChatModelLabel(controller.optionSurface)
  const markdown = useChatMarkdownWiring(tabId)
  const brainstormEnv = useMemo<BrainstormEnv | null>(
    () => (brainstorm ? { ...brainstorm, markdown } : null),
    [brainstorm, markdown]
  )
  const brainstormState = brainstorm?.state ?? null
  const setTabCustomTitle = useAppStore((state) => state.setTabCustomTitle)
  const tabTitle = useTabTitle(tabId)

  const appearance = useChatAppearanceStyle()
  const scroller = useRef<HTMLDivElement | null>(null)
  const agentsCards = useAgentsCardsOnScreen(scroller)
  const unreadItemId = useChatReadPosition({
    target,
    sessionId,
    epoch: controller.epoch,
    journalItems,
    hasOlder: controller.hasOlder,
    scroller
  })

  const answerableAskIds = useMemo(() => new Set(prompts.map((prompt) => prompt.itemId)), [prompts])
  const env = useMemo<ChatTurnEnv>(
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
      watchAgentsCard: agentsCards.watch,
      fork,
      liveAgent: agent,
      harnessCapabilities,
      onForked,
      onReply,
      consult
    }),
    [
      agent,
      consult,
      agentsCards.watch,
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

  const planApprovals = useMemo(() => planApprovalIds(journalItems), [journalItems])
  const taskRoster = useChatTaskRoster({
    turns,
    subagents: subagentRoster,
    backgroundTasks: controller.backgroundTasks,
    prompts
  })
  const hasTaskStrip = backgroundTasks != null
  const agentIdsInStrip = useMemo(
    () =>
      new Set(
        hasTaskStrip
          ? (nativeChatTaskStrip(taskRoster)?.runningTasks ?? []).flatMap((task) =>
              task.kind === 'agent' ? [task.id] : []
            )
          : []
      ),
    [hasTaskStrip, taskRoster]
  )
  const openSubagent = subagents.context.open
  const [revealedTask, setRevealedTask] = useState<ChatTaskReveal | null>(null)
  const taskRosterEnv = useMemo<ChatTaskRosterEnv>(
    () => ({
      roster: taskRoster,
      select: (task, opener) => {
        const chat = opener.closest('[data-chat-view]') ?? opener.ownerDocument
        if (task.promptId !== undefined && focusChatPrompt(chat, task.promptId)) {
          return
        }
        if (task.kind === 'agent') {
          openSubagent(task.id, opener)
        } else {
          setRevealedTask({ taskId: task.id })
        }
      },
      revealed: revealedTask
    }),
    [openSubagent, revealedTask, taskRoster]
  )

  const agentsRunning = useMemo(() => {
    let running = 0
    for (const { entry } of subagentRoster.values()) {
      running += entry.state === 'working' ? 1 : 0
    }
    return running
  }, [subagentRoster])
  const status: ChatHeaderStatus = controller.isWorking
    ? { kind: 'working', startedAt: controller.workingStartedAt ?? null }
    : prompts.length > 0
      ? { kind: 'waiting' }
      : turns.some((turn) => turn.user !== null)
        ? { kind: 'done', agentsRunning }
        : { kind: 'ready', agentsRunning }

  const stuckToBottom = useRef(true)
  const heightBelowTop = useRef<number | null>(null)
  const onScroll = useCallback(() => {
    const element = scroller.current
    if (element) {
      stuckToBottom.current =
        element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX
    }
  }, [])
  const transcriptColumn = useRef<HTMLDivElement | null>(null)
  const pinToBottom = useCallback(() => {
    const element = scroller.current
    if (element && stuckToBottom.current && !element.closest('[inert]')) {
      element.scrollTop = element.scrollHeight
    }
  }, [])
  useLayoutEffect(() => pinToBottom(), [journalItems, pinToBottom])
  useEffect(() => {
    const column = transcriptColumn.current
    const viewport = scroller.current
    if (!column || !viewport || typeof ResizeObserver === 'undefined') {
      return
    }
    // content also grows after it mounts, such as an inline visual reporting its height
    const observer = new ResizeObserver(() => pinToBottom())
    observer.observe(column)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [pinToBottom])
  useLayoutEffect(() => {
    const element = scroller.current
    if (element && heightBelowTop.current !== null) {
      element.scrollTop = element.scrollHeight - heightBelowTop.current
      heightBelowTop.current = null
    }
  }, [controller.olderHistoryGeneration])
  const loadOlder = (): void => {
    const element = scroller.current
    if (element) {
      heightBelowTop.current = element.scrollHeight - element.scrollTop
    }
    void controller.loadOlder()
  }

  const view = (
    <AvatarChatContext.Provider value={avatarFeed ?? null}>
      <ChatTurnEnvContext.Provider value={env}>
        <BrainstormEnvContext.Provider value={brainstormEnv}>
          <div
            data-chat-view=""
            ref={subagents.setPane}
            tabIndex={-1}
            className={cn(
              CHAT_APPEARANCE_CLASS,
              'relative isolate flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-chat-canvas text-chat-foreground outline-none'
            )}
            style={appearance}
            data-native-chat-scheme={appearance.colorScheme}
          >
            <ChatSubagentDetailsContext.Provider value={subagents.context}>
              <ChatTaskRosterContext.Provider value={taskRosterEnv}>
                <div className="contents" inert={subagents.entry !== undefined}>
                  {header ?? (
                    <ChatHeader
                      title={
                        brainstormState
                          ? translate(
                              'components.chat.brainstorm.headerTitle',
                              'Brainstorm: {{title}}',
                              {
                                title: brainstormState.title
                              }
                            )
                          : (headerTitle ?? tabTitle ?? structuredAgentLabel(agent))
                      }
                      agentLabel={structuredAgentLabel(agent)}
                      modelLabel={modelLabel}
                      status={status}
                      contextUsage={controller.contextUsage}
                      journalItems={journalItems}
                      journalEpoch={controller.epoch}
                      sessionAgent={agent}
                      target={target}
                      sessionId={sessionId}
                      forkAvailable={hostServesV1ChatMethods}
                      onRename={
                        tabId !== undefined && tabTitle !== undefined && brainstormState === null
                          ? (title) => setTabCustomTitle(tabId, title)
                          : undefined
                      }
                      onForked={onForked}
                      {...(brainstormState
                        ? {
                            brainstormChip: (
                              <BrainstormReadOnlyChip
                                readOnly={brainstormState.readOnly}
                                {...(brainstormPanel || !onOpenBrainstormPanel
                                  ? {}
                                  : { onOpenPanel: onOpenBrainstormPanel })}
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
                      <div className="relative min-h-0 flex-1">
                        {findBar && (
                          <div className="pointer-events-none absolute inset-x-4 top-2 z-20 flex justify-end">
                            {findBar}
                          </div>
                        )}
                        <div
                          ref={scroller}
                          data-native-chat-scroll=""
                          onScroll={onScroll}
                          className="chat-view-list h-full overflow-y-auto scrollbar-sleek"
                        >
                          <div
                            ref={transcriptColumn}
                            data-native-chat-transcript-column=""
                            data-chat-media-transcript=""
                            className={cn(
                              'mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 px-3 pb-4 sm:px-4',
                              // the find bar floats over the top of the list; keep its height clear
                              findBar ? 'pt-12' : 'pt-4'
                            )}
                          >
                            {controller.hasOlder && (
                              <div className="flex justify-center">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  disabled={controller.loadingOlder}
                                  onClick={loadOlder}
                                >
                                  {controller.loadingOlder
                                    ? translate(
                                        'components.chat.view.loadingOlderMessages',
                                        'Loading older messages'
                                      )
                                    : translate(
                                        'components.chat.view.loadOlderMessages',
                                        'Load older messages'
                                      )}
                                </Button>
                              </div>
                            )}
                            {controller.status === 'error' && (
                              <p role="alert" className="text-sm text-destructive">
                                {translate(
                                  'components.chat.view.couldNotLoadChat',
                                  'Could not load this chat.'
                                )}
                              </p>
                            )}
                            <ChatTurnList
                              turns={turns}
                              isWorking={controller.isWorking}
                              sessionId={sessionId}
                              epoch={controller.epoch}
                              unreadItemId={unreadItemId}
                            />
                            {turns.length === 0 ? emptyState : null}
                            <BrainstormTranscriptFooter />
                          </div>
                        </div>
                      </div>
                      {backgroundTasks}
                      <AgentDock
                        key={childScope}
                        roster={subagentRoster}
                        agentIdsOnScreen={agentsCards.agentIdsOnScreen}
                        agentIdsInStrip={agentIdsInStrip}
                        workers={workers}
                      />
                      {aboveComposer ? (
                        <div className="mx-auto flex w-full max-w-(--chat-content-max-width) px-3 pt-2 sm:px-4">
                          {aboveComposer}
                        </div>
                      ) : null}
                      <ChatQuestionBand prompts={prompts} planApprovalIds={planApprovals} />
                      {composer}
                    </div>
                    {reviewView}
                    {reviewView ? null : planPanel}
                    {reviewView ? null : visualPanel}
                    {reviewView ? null : brainstormPanel}
                  </div>
                </div>
                {subagents.pane && (
                  <ChatSubagentSheet
                    container={subagents.pane}
                    entry={subagents.entry}
                    entries={subagents.entries}
                    details={
                      subagents.entry
                        ? subagents.context.details.get(subagents.entry.id)
                        : undefined
                    }
                    onSelect={subagents.select}
                    onClose={subagents.close}
                    onRestoreFocus={subagents.restoreFocus}
                    markdown={markdown}
                    waiting={prompts.length > 0}
                    hasOlder={controller.hasOlder}
                    loadingOlder={controller.loadingOlder}
                    onLoadOlder={loadOlder}
                  />
                )}
              </ChatTaskRosterContext.Provider>
            </ChatSubagentDetailsContext.Provider>
          </div>
        </BrainstormEnvContext.Provider>
      </ChatTurnEnvContext.Provider>
    </AvatarChatContext.Provider>
  )
  return (
    <ChatAppearanceContext.Provider value={appearance}>
      <ChatMediaGalleryProvider key={`${childScope}:${attachmentPairingRevision(target) ?? ''}`}>
        {view}
      </ChatMediaGalleryProvider>
    </ChatAppearanceContext.Provider>
  )
}
