import { useCallback, useMemo, useRef, useState } from 'react'
import type { AgentType } from '../../../../../shared/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { AvatarChatMount } from '@/components/chat-plugin/chat-view-contract'
import { openStructuredAgentSessionProvisionalTab } from '@/lib/structured-agent-session-launch-surface'
import { isChatEngineId } from '@/lib/chat-provider-agents'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { useNativeChatImageRuntimeContext } from '@/components/native-chat/native-chat-image-runtime-context'
import { ChatView, useTabTitle } from '../ChatView'
import { useConsultTurnEnv } from '../consult/use-consult-turn-env'
import { WorkflowPanel } from '../workflows/WorkflowControls'
import { useWorkflowPending } from '../workflows/workflow-pending-launches'
import { useWorkflow } from '../workflows/use-workflow'
import { useChatWorkflowStart } from '../workflows/use-chat-workflow-start'
import { useWorkflowCommandHold } from '../workflows/use-workflow-command-hold'
import { PlanPanel } from '../panels/PlanPanel'
import { VisualPanel } from '../panels/VisualPanel'
import { ChatErrorActionsProvider } from '../turn/chat-error-actions'
import { ChatDeliveryNoticesContext } from '../turn/chat-delivery-error'
import { useChatMarkdownWiring } from '../turn/use-chat-markdown-wiring'
import { workflowRequest } from '../composer/composer-commands'
import type { ComposerHandle } from '../composer/composer-types'
import { BackgroundTasksPanel } from './BackgroundTasksPanel'
import { ChatFindBar } from './ChatFindBar'
import { chatFindGeometry, chatFindScrollDelta } from './chat-find-visibility'
import { ReadOnlyAvatarSession } from './ReadOnlyAvatarSession'
import { ChatSessionComposerSlot } from './ChatSessionComposerSlot'
import { useChatFind } from './use-chat-find'
import { useChatSessionWiring } from './use-chat-session-wiring'
import { useChatSplitShortcut } from './use-chat-split-shortcut'
import { useChatReply } from './use-chat-reply'
import { useChatFork } from './use-chat-fork'
import { workspaceImageReaderFor } from './workspace-image-reading'

export type ChatSessionProps = {
  tabId: string
  groupId?: string
  sessionId: string
  target: RuntimeClientTarget
  /** The harness the tab was opened with; the chat's own, after a switch, comes from its status. */
  agent: AgentType
  isVisible: boolean
  /** This pane's split group holds focus; a revealed sibling column must not take the caret. */
  isFocusedGroup: boolean
  /** The avatar's pinned conversation: its own header and slots, follow-ups that queue
   *  unless explicitly steered, and a focus request instead of tab reveal focus. */
  avatar?: AvatarChatMount
  /** Each new value focuses the composer, tabs included. */
  focusRequest?: number
}

export type { AvatarChatMount } from '@/components/chat-plugin/chat-view-contract'

type OpenPanel =
  | { kind: 'plan'; version: number }
  | { kind: 'visual'; viewId: string }
  | { kind: 'workflow' }

const TRANSCRIPT_SCROLL_SELECTOR = '[data-native-chat-scroll]'

/**
 * A structured chat tab: builds the session controller the way the app always has and hands it to
 * `ChatView` with the composer, panels, dock, background tasks and find supplied.
 */
export function ChatSession(props: ChatSessionProps): React.JSX.Element {
  return props.avatar?.readOnly ? (
    <ReadOnlyAvatarSession {...props} avatar={props.avatar} />
  ) : (
    <LiveChatSession {...props} />
  )
}

function LiveChatSession(props: ChatSessionProps): React.JSX.Element {
  const { tabId, groupId, sessionId, target, isVisible, isFocusedGroup, avatar } = props
  const rootRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<ComposerHandle>(null)
  const session = useChatSessionWiring({ ...props, rootRef, composerRef })
  const {
    agent,
    agentLabel,
    ownerWorktreeId,
    paneKey,
    provisionalLaunch,
    controller,
    hostOutage,
    peer,
    consult,
    readFailedFinally,
    composerReady,
    composerFocus,
    errorActions
  } = session
  const { reply, startReply, dismissReply, revealReply } = useChatReply(
    paneKey,
    composerRef,
    rootRef
  )
  const chatLabel = useTabTitle(tabId) ?? agentLabel
  const consultTurnEnv = useConsultTurnEnv({
    consult,
    target,
    journalItems: controller.journalItems,
    worktreeId: ownerWorktreeId,
    tabId,
    chatLabel,
    leadLabel: agentLabel
  })

  const revealFindMatch = useCallback((match: Range, bar: DOMRectReadOnly | null) => {
    const scroller = rootRef.current?.querySelector<HTMLElement>(TRANSCRIPT_SCROLL_SELECTOR)
    if (!scroller) {
      return
    }
    const geometry = chatFindGeometry(scroller)
    geometry.scrollIntoBoxes(match)
    if (geometry.inView(match, bar)) {
      return
    }
    const delta = chatFindScrollDelta(
      match.getBoundingClientRect(),
      scroller.getBoundingClientRect(),
      bar
    )
    const maxScrollTop = scroller.scrollHeight - scroller.clientHeight
    scroller.scrollTop = Math.min(Math.max(scroller.scrollTop + delta, 0), maxScrollTop)
  }, [])
  const find = useChatFind(isVisible && isFocusedGroup, rootRef, composerFocus, revealFindMatch)
  const onSplitKeyDown = useChatSplitShortcut(tabId, groupId)

  const [panel, setPanel] = useState<OpenPanel | null>(null)
  const closePanel = useCallback(() => setPanel(null), [])
  const onOpenPlan = useCallback((version: number) => setPanel({ kind: 'plan', version }), [])
  const onOpenVisual = useCallback((viewId: string) => setPanel({ kind: 'visual', viewId }), [])
  const onOpenWorkflowPanel = useCallback(() => setPanel({ kind: 'workflow' }), [])
  const journalItems = useMemo(() => [...controller.journalItems], [controller.journalItems])
  const markdown = useChatMarkdownWiring(tabId)
  const imageRuntimeContext = useNativeChatImageRuntimeContext(tabId)
  const readWorkspaceImage = useMemo(
    () => workspaceImageReaderFor(imageRuntimeContext),
    [imageRuntimeContext]
  )
  const send = controller.send
  const { sendThroughLaunch } = provisionalLaunch
  const sendPlanFeedback = useCallback(
    async (text: string) => sendThroughLaunch(text, false, () => send(text)),
    [send, sendThroughLaunch]
  )

  const onForked = useCallback(
    (forkedSessionId: string, forkedAgent: string = agent) => {
      if (ownerWorktreeId === null || !isChatEngineId(forkedAgent)) {
        return
      }
      openStructuredAgentSessionProvisionalTab({
        worktreeId: ownerWorktreeId,
        executionHostId: executionHostIdForStructuredTarget(target),
        sessionId: forkedSessionId,
        agent: forkedAgent,
        afterTabId: tabId
      })
    },
    [agent, ownerWorktreeId, tabId, target]
  )
  const fork = useChatFork({
    target,
    sessionId,
    tabId,
    worktreeId: ownerWorktreeId,
    items: controller.journalItems,
    working: controller.isWorking,
    fence: controller.fence,
    onForked
  })

  const pendingCommand = useWorkflowPending([tabId, sessionId])
  const workflow = useWorkflow({
    target,
    sessionId,
    fence: controller.fence,
    latestWorkflow: controller.latestWorkflow
  })
  const workflowState = workflow.state
  const workflowAwaitsIdea = Boolean(pendingCommand && !workflowState)
  const continuation =
    !avatar && !workflowAwaitsIdea && !hostOutage ? controller.usageLimitContinuation : null
  const startWorkflow = useChatWorkflowStart({
    tabId,
    sessionId,
    worktreeId: ownerWorktreeId,
    fence: controller.fence,
    launch: provisionalLaunch,
    start: workflow.start
  })
  // A chat that has no runtime yet drops a start.
  const dropsStart = provisionalLaunch.transportEnabled && controller.fence === null
  const workflowHold = useWorkflowCommandHold(
    (text) =>
      workflow.catalogPending ||
      (dropsStart && workflowRequest(text, workflow.commands, pendingCommand) !== null),
    sessionId
  )
  const workflowKey = workflow.snapshot?.instanceId ?? (workflowAwaitsIdea ? 'pending' : null)
  const [panelOpenedFor, setPanelOpenedFor] = useState<string | null>(null)
  if (workflowKey !== null && panelOpenedFor !== workflowKey) {
    setPanelOpenedFor(workflowKey)
    setPanel({ kind: 'workflow' })
  }
  const planPanel =
    panel?.kind === 'plan' ? (
      <PlanPanel
        items={journalItems}
        prompts={controller.prompts}
        respond={controller.respond}
        openVersion={panel.version}
        onClose={closePanel}
        onSendMessage={sendPlanFeedback}
        onOpenLink={markdown.onOpenLink}
      />
    ) : undefined
  const visualPanel =
    panel?.kind === 'visual' ? (
      <VisualPanel
        items={journalItems}
        sessionId={sessionId}
        target={target}
        workspaceRoot={imageRuntimeContext?.worktreePath ?? null}
        openViewId={panel.viewId}
        onClose={closePanel}
        worktreeId={ownerWorktreeId}
        onOpenLink={markdown.onOpenLink}
        {...(readWorkspaceImage ? { readWorkspaceImage } : {})}
      />
    ) : undefined

  const workflowPanel =
    panel?.kind === 'workflow' ? <WorkflowPanel onClose={closePanel} /> : undefined
  return (
    <div
      ref={rootRef}
      data-native-chat-root="true"
      data-native-chat-working={controller.isWorking ? 'true' : 'false'}
      tabIndex={-1}
      onKeyDownCapture={(event) => {
        find.onKeyDownCapture(event)
        onSplitKeyDown(event)
      }}
      className="flex h-full min-h-0 w-full flex-col focus:outline-none"
    >
      <ChatDeliveryNoticesContext.Provider value={session.deliveryNotices}>
        <ChatErrorActionsProvider actions={errorActions}>
          <ChatView
            controller={controller}
            sessionId={sessionId}
            agent={agent}
            target={target}
            tabId={tabId}
            {...(avatar?.feed ? { avatarFeed: avatar.feed } : {})}
            onOpenPlan={onOpenPlan}
            onOpenVisual={onOpenVisual}
            onForked={onForked}
            canStartFresh={peer === null}
            {...(avatar ? {} : { fork })}
            {...(composerReady && !avatar && !workflowAwaitsIdea ? { onReply: startReply } : {})}
            workspaceRoot={imageRuntimeContext?.worktreePath ?? null}
            worktreeId={ownerWorktreeId}
            {...(readWorkspaceImage ? { readWorkspaceImage } : {})}
            planPanel={planPanel}
            visualPanel={visualPanel}
            workflow={workflow}
            workflowPanel={workflowPanel}
            onOpenWorkflowPanel={onOpenWorkflowPanel}
            {...(avatar
              ? {
                  header: avatar.header,
                  aboveComposer: avatar.aboveComposer,
                  emptyState: avatar.emptyState
                }
              : {})}
            {...(workflowAwaitsIdea
              ? {
                  headerTitle: workflow.routes.find(
                    (r) => r.workflow.slashCommand === pendingCommand
                  )?.workflow.title
                }
              : {})}
            backgroundTasks={
              <BackgroundTasksPanel
                sessionId={sessionId}
                paneKey={paneKey}
                isVisible={isVisible}
                backgroundTasks={controller.backgroundTasks}
                stopBackgroundTask={controller.stopBackgroundTask}
              />
            }
            findBar={find.isOpen ? <ChatFindBar find={find} isVisible={isVisible} /> : undefined}
            {...(peer || avatar ? {} : { consult: consultTurnEnv })}
            composer={
              readFailedFinally ? undefined : (
                <ChatSessionComposerSlot
                  session={session}
                  composerRef={composerRef}
                  sessionId={sessionId}
                  target={target}
                  tabId={tabId}
                  isVisible={isVisible}
                  isFocusedGroup={isFocusedGroup}
                  {...(avatar ? { avatar } : {})}
                  continuation={continuation}
                  {...(reply ? { reply, dismissReply, revealReply } : {})}
                  {...(avatar
                    ? {}
                    : {
                        fork,
                        workflow: {
                          served: workflow.served,
                          pendingCommand,
                          commands: workflow.commands,
                          hold: workflowHold,
                          start: startWorkflow
                        },
                        consult
                      })}
                />
              )
            }
          />
        </ChatErrorActionsProvider>
      </ChatDeliveryNoticesContext.Provider>
    </div>
  )
}
