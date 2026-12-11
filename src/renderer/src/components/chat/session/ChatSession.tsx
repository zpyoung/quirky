import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { structuredAgentSessionPaneKey } from '../../../../../shared/structured-agent-session-projection'
import { pendingPromptsAllUnanswerableHere } from '../../../../../shared/agent-session-approval-subject'
import { dispatchWasWithdrawn } from '../../../../../shared/structured-agent-session-dispatch-rejection'
import type { AgentType } from '../../../../../shared/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { openStructuredAgentSessionProvisionalTab } from '@/lib/structured-agent-session-launch-surface'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { isWebClientLocation } from '@/lib/web-client-location'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/native-chat-composer-draft-store'
import {
  NativeChatInstallSlot,
  useNativeChatInstallSlot
} from '@/components/native-chat/NativeChatInstallSlot'
import { useNativeChatImageRuntimeContext } from '@/components/native-chat/native-chat-image-runtime-context'
import { structuredSessionNotices } from '@/components/native-chat/native-chat-structured-session-notices'
import { nativeChatStructuredStopControls } from '@/components/native-chat/native-chat-structured-stop-controls'
import { structuredAgentSessionReadFailureNotice } from '@/components/native-chat/structured-agent-session-read-failure-notice'
import { useStructuredAgentSessionHostExecution } from '@/components/native-chat/StructuredAgentSessionStatusBridge'
import {
  isClaudeSignInFailureKind,
  useNativeChatClaudeSignIn
} from '@/components/native-chat/native-chat-claude-sign-in'
import type { StructuredAgentSessionQueuedMessagesController } from '@/components/native-chat/use-structured-agent-session-queued-messages'
import { useNativeChatAvailabilityNotice } from '@/components/native-chat/use-native-chat-availability-notice'
import { useNativeChatComposerError } from '@/components/native-chat/use-native-chat-composer-notice'
import {
  useNativeChatComposerRevealFocus,
  type NativeChatComposerFocusHandle
} from '@/components/native-chat/use-native-chat-composer-reveal-focus'
import { useNativeChatHostOutage } from '@/components/native-chat/use-native-chat-host-outage'
import { useNativeChatHostOutageNotice } from '@/components/native-chat/use-native-chat-host-outage-notice'
import { useNativeChatHostPermissionGate } from '@/components/native-chat/use-native-chat-host-permission-gate'
import { useNativeChatProvisionalLaunch } from '@/components/native-chat/use-native-chat-provisional-launch'
import { useNativeChatRewindHost } from '@/components/native-chat/use-native-chat-rewind-host'
import { useNativeChatTabOwnerWorktreeId } from '@/components/native-chat/use-native-chat-tab-owner'
import { useStructuredAgentSession } from '@/components/native-chat/use-structured-agent-session'
import { useStructuredAgentSessionDeliveryNotices } from '@/components/native-chat/use-structured-agent-session-delivery-notices'
import { useWorkstreamOrchestratorNotice } from '@/components/fork-workstreams/use-workstream-orchestrator-notice'
import { useStructuredAgentSessionStartFailureFacts } from '@/components/native-chat/use-structured-agent-session-start-failure-facts'
import { ChatView, useTabTitle } from '../ChatView'
import { ChatHostMcp } from '../panels/ChatHostMcp'
import { PeerSessionFooter } from '../consult/PeerSessionFooter'
import { useConsult } from '../consult/use-consult'
import { useConsultTurnEnv } from '../consult/use-consult-turn-env'
import { usePeerSession } from '../consult/use-peer-session'
import { BrainstormEmptyState } from '../brainstorm/BrainstormEmptyState'
import { BrainstormPanel } from '../brainstorm/BrainstormPanel'
import { BrainstormSpecReviewView } from '../brainstorm/BrainstormSpecReviewView'
import { BrainstormUxReviewView } from '../brainstorm/BrainstormUxReviewView'
import { useBrainstormPending } from '../brainstorm/brainstorm-pending-launches'
import { useBrainstorm } from '../brainstorm/use-brainstorm'
import { useChatBrainstormStart } from '../brainstorm/use-chat-brainstorm-start'
import { PlanPanel } from '../panels/PlanPanel'
import { VisualPanel } from '../panels/VisualPanel'
import { ChatErrorActionsProvider } from '../turn/chat-error-actions'
import type { ChatReplyTarget } from '../turn/ChatReply'
import { useChatMarkdownWiring } from '../turn/use-chat-markdown-wiring'
import type { ComposerHandle } from '../composer/composer-types'
import { BackgroundTasksPanel } from './BackgroundTasksPanel'
import type { AvatarFeed } from '../../avatar/blocks/avatar-block-feed'
import { ChatFindBar } from './ChatFindBar'
import { chatFindGeometry, chatFindScrollDelta } from './chat-find-visibility'
import { ChatUsageLimitActions } from './ChatUsageLimitActions'
import { ChatSessionComposer } from './ChatSessionComposer'
import { useChatFind } from './use-chat-find'
import { useChatSessionErrorActions } from './use-chat-session-error-actions'
import { useLiveChatAgent } from './use-live-chat-agent'
import { useChatSplitShortcut } from './use-chat-split-shortcut'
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
  /** The avatar's chat mounted in the sidebar: its own header and slots, sends that queue and never
   *  steer, and a focus request in place of the reveal focus a sidebar mount must not run. */
  avatar?: AvatarChatMount
}

export type AvatarChatMount = {
  header: ReactNode
  aboveComposer?: ReactNode
  emptyState?: ReactNode
  /** Prepended to each message as it is sent; null sends the text alone. */
  takeMessagePrefix: () => string | null
  /** Each new value focuses the composer. */
  focusRequest: number
  /** The Avatar runtime incarnation and checked thread locator. */
  historyScope: string
  /** The avatar's state, rules and log, which draw Quirky's own rows and claim chips in the chat. */
  feed?: AvatarFeed
}

type OpenPanel =
  | { kind: 'plan'; version: number }
  | { kind: 'visual'; viewId: string }
  | { kind: 'brainstorm' }

type BrainstormReview = { kind: 'ux' | 'spec'; stepId: string }

const TRANSCRIPT_SCROLL_SELECTOR = '[data-native-chat-scroll]'

/**
 * A structured chat tab: builds the session controller the way the app always has and hands it to
 * `ChatView` with the composer, panels, dock, background tasks and find supplied.
 */
export function ChatSession(props: ChatSessionProps): React.JSX.Element {
  const { tabId, groupId, sessionId, target, isVisible, isFocusedGroup, avatar } = props
  const agent = useLiveChatAgent(sessionId, target, props.agent)
  const ownerWorktreeId = useNativeChatTabOwnerWorktreeId(tabId)
  const provisionalLaunch = useNativeChatProvisionalLaunch(ownerWorktreeId, sessionId)
  const launchFailure = provisionalLaunch.failure
  const hasCodexVersionProblem =
    launchFailure?.code === 'agent_session_operation_invalid' &&
    launchFailure.details?.codexInstallation?.installedVersion != null
  const codexVersionHost = useAppStore((state) =>
    hasCodexVersionProblem && target.kind === 'environment'
      ? state.runtimeEnvironments.find(({ id }) => id === target.environmentId)?.name
      : undefined
  )
  const hostExecution = useStructuredAgentSessionHostExecution(sessionId, target)
  const paneKey = useMemo(() => structuredAgentSessionPaneKey(tabId, sessionId), [sessionId, tabId])
  const queueFollowUpsSetting = useAppStore(
    (store) => store.settings?.nativeChatQueueFollowUps !== false
  )
  const rootRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<ComposerHandle>(null)
  const [replyDraft, setReplyDraft] = useState<{
    paneKey: string
    target: ChatReplyTarget
  } | null>(null)
  const reply = replyDraft?.paneKey === paneKey ? replyDraft.target : null
  const startReply = useCallback(
    (target: ChatReplyTarget) => {
      if (composerRef.current) {
        setReplyDraft({ paneKey, target })
        composerRef.current.focus()
      }
    },
    [paneKey]
  )
  const dismissReply = useCallback((target: ChatReplyTarget) => {
    setReplyDraft((current) => (current?.target === target ? null : current))
  }, [])
  const revealReply = useCallback((itemId: string) => {
    rootRef.current
      ?.querySelector(`[data-chat-reply-item="${CSS.escape(itemId)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [])
  const composerFocus = useRef<NativeChatComposerFocusHandle>({
    focus: () => {
      const composer = composerRef.current
      composer?.focus()
      return composer !== null
    },
    contains: (node) =>
      node !== null &&
      (rootRef.current?.querySelector('[data-composer-mode]')?.contains(node) ?? false)
  })
  const { rewindHost } = useNativeChatRewindHost({ sessionId, target, isVisible }, composerFocus)
  const controller = useStructuredAgentSession({
    sessionId,
    target,
    agent,
    isVisible,
    composerScopeKey: structuredAgentSessionDraftScopeKey(sessionId),
    queueFollowUps: avatar !== undefined || queueFollowUpsSetting,
    avatarHistoryScope: avatar?.historyScope,
    hostStopping: hostExecution.stopping,
    hostOptionStamp: hostExecution.optionStamp,
    providerStarting: hostExecution.phase === 'starting',
    providerRunning: hostExecution.phase === 'ready',
    rewind: rewindHost,
    transportEnabled: provisionalLaunch.transportEnabled,
    ...(provisionalLaunch.launch ? { launch: provisionalLaunch.launch } : {})
  })
  const refreshCommands = useRef(controller.refreshCommands)
  refreshCommands.current = controller.refreshCommands
  useEffect(() => {
    if (isVisible && provisionalLaunch.transportEnabled) {
      refreshCommands.current()
    }
  }, [isVisible, provisionalLaunch.transportEnabled])

  const agentLabel = structuredAgentLabel(agent)
  const stopControls = nativeChatStructuredStopControls(controller, hostExecution.stopping)
  const { composerError, reportComposerError } = useNativeChatComposerError(
    controller.commandRefusalCauses
  )
  const hostOutage = useNativeChatHostOutage(target)
  const hostNotice = useNativeChatHostOutageNotice(hostOutage)
  const orchestratorNotice = useWorkstreamOrchestratorNotice(sessionId)
  const hostPermission = useNativeChatHostPermissionGate(target, agent, agentLabel)
  const hostHeld = hostPermission.sendBlockedReason !== null
  const install = useNativeChatInstallSlot({ target, agent, isVisible }, agentLabel, 'strip')

  const neverSteers = avatar !== undefined
  const queue = useMemo<StructuredAgentSessionQueuedMessagesController>(
    () =>
      neverSteers
        ? {
            ...controller.queuedMessages,
            steer: async () => undefined,
            steerFirst: () => false,
            ...(hostHeld ? { resume: async () => false } : {})
          }
        : hostHeld
          ? {
              ...controller.queuedMessages,
              steer: async () => undefined,
              resume: async () => false,
              steerFirst: () => false,
              ...(controller.queuedMessages.sendAll
                ? { sendAll: { ...controller.queuedMessages.sendAll, enabled: false } }
                : {})
            }
          : controller.queuedMessages,
    [controller.queuedMessages, hostHeld, neverSteers]
  )

  const needsFailureFacts =
    controller.queuedMessages.cards.some((card) => card.state === 'returned') ||
    controller.submissions.some(
      (submission) => submission.dispatchState === 'rejected' && !dispatchWasWithdrawn(submission)
    )
  const startFailures = useStructuredAgentSessionStartFailureFacts(
    controller.journalItems,
    needsFailureFacts || agent === 'claude'
  )
  const deliveryNotices = useStructuredAgentSessionDeliveryNotices({
    pending: controller.pending,
    submissions: controller.submissions,
    journalItems: controller.journalItems,
    startFailures,
    agentName: agentLabel
  })
  const readFailure =
    controller.status === 'error' && !(hostOutage && !controller.readRefusal)
      ? structuredAgentSessionReadFailureNotice(controller.readRefusal)
      : null
  const readFailedFinally = readFailure?.final === true
  const availability = useNativeChatAvailabilityNotice({
    // While Install shows, it already says the agent is missing and offers the one fix.
    unavailable: install.slot.kind === 'install' ? null : controller.unavailable,
    agent,
    agentLabel,
    launchFailure: provisionalLaunch.lifecycle === 'failed' ? provisionalLaunch.failure : null,
    journalItems: controller.journalItems,
    submissions: controller.submissions,
    deliveryNotices
  })
  const claudeSignIn = useNativeChatClaudeSignIn({
    agent,
    target,
    failure: provisionalLaunch.failure,
    failureRows: startFailures.filter((fact) => isClaudeSignInFailureKind(fact.kind)).length
  })
  const launch = { ...provisionalLaunch, retry: provisionalLaunch.retry }
  const notices = structuredSessionNotices({
    launch: install.slot.kind === 'install' ? { ...launch, lifecycle: null } : launch,
    agentLabel,
    hostLabel: hasCodexVersionProblem
      ? (codexVersionHost ??
        (target.kind === 'local' && !isWebClientLocation()
          ? translate('components.managed-runtime.thisComputer', 'this computer')
          : translate('components.native-chat.launchNotice.chatHost', 'the chat host')))
      : undefined,
    sessionError: readFailure ? readFailure.text : controller.error,
    composerError,
    claudeSignIn,
    availability,
    hostPermission: hostPermission.notice
  })
  if (hostNotice) {
    notices.push(hostNotice)
  }
  if (orchestratorNotice) {
    notices.push(orchestratorNotice)
  }

  const { peer, refresh: refreshPeer } = usePeerSession(
    target,
    sessionId,
    provisionalLaunch.transportEnabled,
    isVisible,
    hostExecution.optionStamp
  )
  const consult = useConsult({
    sessionId,
    target,
    fence: controller.fence,
    ...(peer ? { leadSessionId: peer.leadSessionId } : {})
  })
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

  const promptsUnanswerable = pendingPromptsAllUnanswerableHere(controller.prompts)
  // a peer session takes no messages, so nothing may pull focus to a composer it doesn't have
  const composerReady =
    (controller.prompts.length === 0 || promptsUnanswerable) && !readFailedFinally && !peer
  useNativeChatComposerRevealFocus({
    tabId,
    rootRef,
    composerRef: composerFocus,
    isVisible,
    isFocusedGroup,
    composerReady: composerReady && install.slot.kind !== 'install'
  })

  const focusRequest = avatar?.focusRequest ?? 0
  useEffect(() => {
    if (focusRequest > 0) {
      composerRef.current?.focus()
    }
  }, [focusRequest])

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
  const onOpenBrainstormPanel = useCallback(() => setPanel({ kind: 'brainstorm' }), [])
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

  const errorActions = useChatSessionErrorActions({
    tabId,
    sessionId,
    agent,
    target,
    ownerWorktreeId,
    retryLaunch: provisionalLaunch.lifecycle === 'failed' ? provisionalLaunch.retry : undefined
  })

  const onForked = useCallback(
    (forkedSessionId: string, forkedAgent: string = agent) => {
      if (ownerWorktreeId === null || !isTuiAgent(forkedAgent)) {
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

  const onBrainstormResumedElsewhere = useCallback(
    (resumedSessionId: string, resumedAgent: string) => {
      if (ownerWorktreeId === null || !isTuiAgent(resumedAgent)) {
        return
      }
      openStructuredAgentSessionProvisionalTab({
        worktreeId: ownerWorktreeId,
        executionHostId: executionHostIdForStructuredTarget(target),
        sessionId: resumedSessionId,
        agent: resumedAgent,
        afterTabId: tabId
      })
    },
    [ownerWorktreeId, tabId, target]
  )
  const brainstormBase = useBrainstorm({
    sessionId,
    target,
    agent,
    journalItems: controller.journalItems,
    fence: controller.fence,
    agentLabel,
    onResumedInNewChat: onBrainstormResumedElsewhere
  })
  const [review, setReview] = useState<BrainstormReview | null>(null)
  const brainstorm = useMemo(
    () => ({
      ...brainstormBase,
      openUxReview: (stepId: string) => setReview({ kind: 'ux', stepId }),
      openSpecReview: (stepId: string) => setReview({ kind: 'spec', stepId })
    }),
    [brainstormBase]
  )
  const brainstormState = brainstorm.state
  const brainstormAwaitsIdea = useBrainstormPending([tabId, sessionId]) && brainstormState === null
  const continuation =
    !avatar && !brainstormAwaitsIdea && !hostOutage ? controller.usageLimitContinuation : null
  const startBrainstorm = useChatBrainstormStart({
    tabId,
    sessionId,
    worktreeId: ownerWorktreeId,
    fence: controller.fence,
    launch: provisionalLaunch,
    start: brainstormBase.actions.start
  })
  const brainstormKey = brainstormState?.brainstormId ?? (brainstormAwaitsIdea ? 'pending' : null)
  const [panelOpenedFor, setPanelOpenedFor] = useState<string | null>(null)
  if (brainstormKey !== null && panelOpenedFor !== brainstormKey) {
    setPanelOpenedFor(brainstormKey)
    setPanel({ kind: 'brainstorm' })
  }
  const activeReview =
    review !== null && brainstorm.steps.some((entry) => entry.body.stepId === review.stepId)
      ? review
      : null
  const closeReview = useCallback(() => setReview(null), [])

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

  const brainstormPanel =
    panel?.kind === 'brainstorm' ? <BrainstormPanel onClose={closePanel} /> : undefined
  const reviewView =
    activeReview === null || brainstormState === null ? undefined : activeReview.kind === 'ux' ? (
      <BrainstormUxReviewView stepId={activeReview.stepId} onClose={closeReview} />
    ) : (
      <BrainstormSpecReviewView stepId={activeReview.stepId} onClose={closeReview} />
    )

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
          {...(avatar ? {} : { fork })}
          {...(composerReady && !avatar && !brainstormAwaitsIdea ? { onReply: startReply } : {})}
          workspaceRoot={imageRuntimeContext?.worktreePath ?? null}
          worktreeId={ownerWorktreeId}
          {...(readWorkspaceImage ? { readWorkspaceImage } : {})}
          planPanel={planPanel}
          visualPanel={visualPanel}
          brainstorm={brainstorm}
          brainstormPanel={brainstormPanel}
          reviewView={reviewView}
          onOpenBrainstormPanel={onOpenBrainstormPanel}
          {...(avatar
            ? {
                header: avatar.header,
                aboveComposer: avatar.aboveComposer,
                emptyState: avatar.emptyState
              }
            : {})}
          {...(brainstormAwaitsIdea
            ? {
                emptyState: <BrainstormEmptyState />,
                headerTitle: translate(
                  'components.chat.brainstorm.newBrainstormTitle',
                  'New brainstorm'
                )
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
            readFailedFinally ? undefined : peer ? (
              <PeerSessionFooter
                notices={notices}
                peerName={peer.name}
                retired={peer.retired}
                onStartFresh={
                  consult.served && !peer.retired
                    ? async () => {
                        if (await consult.actions.startFresh(peer.peerKey)) {
                          refreshPeer()
                        }
                      }
                    : undefined
                }
              />
            ) : (
              <>
                {composerReady ? (
                  <NativeChatInstallSlot slot={install.slot} agentLabel={agentLabel} />
                ) : null}
                {isVisible && !avatar && ownerWorktreeId ? (
                  <ChatHostMcp target={target} agent={agent} worktreeId={ownerWorktreeId} />
                ) : null}
                <ChatUsageLimitActions
                  target={target}
                  continuation={continuation}
                  blocked={hostHeld || install.sendBlockedReason !== null}
                />
                <ChatSessionComposer
                  ref={composerRef}
                  controller={controller}
                  sessionId={sessionId}
                  agent={agent}
                  target={target}
                  isVisible={isVisible}
                  tabId={tabId}
                  paneKey={paneKey}
                  worktreeId={ownerWorktreeId ?? undefined}
                  queue={queue}
                  sendThroughLaunch={provisionalLaunch.sendThroughLaunch}
                  spokenRepliesInForeground={isVisible && isFocusedGroup}
                  starting={provisionalLaunch.starting}
                  transportEnabled={provisionalLaunch.transportEnabled}
                  sendBlockedReason={hostPermission.sendBlockedReason ?? install.sendBlockedReason}
                  unavailableHint={install.unavailableHint}
                  working={stopControls.composer.isWorking}
                  onStop={stopControls.composer.onStop}
                  notices={notices}
                  onError={reportComposerError}
                  {...(reply ? { reply, dismissReply, revealReply } : {})}
                  {...(avatar
                    ? { avatar: { takeMessagePrefix: avatar.takeMessagePrefix } }
                    : {
                        fork,
                        brainstorm: { awaitingIdea: brainstormAwaitsIdea, start: startBrainstorm },
                        consult
                      })}
                />
              </>
            )
          }
        />
      </ChatErrorActionsProvider>
    </div>
  )
}
