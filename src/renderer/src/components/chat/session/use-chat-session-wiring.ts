import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { structuredAgentSessionPaneKey } from '../../../../../shared/structured-agent-session-projection'
import { pendingPromptsAllUnanswerableHere } from '../../../../../shared/agent-session-approval-subject'
import { dispatchWasWithdrawn } from '../../../../../shared/structured-agent-session-dispatch-rejection'
import type { AgentType } from '../../../../../shared/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { useAppStore } from '@/store'
import type { AvatarChatMount } from '@/components/chat-plugin/chat-view-contract'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { useHostPluginAgentStatus } from '@/lib/plugin-agent-status-hook'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { isWebClientLocation } from '@/lib/web-client-location'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/native-chat-composer-draft-store'
import { useNativeChatInstallSlot } from '@/components/native-chat/NativeChatInstallSlot'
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
import { useStructuredAgentSessionStartFailureFacts } from '@/components/native-chat/use-structured-agent-session-start-failure-facts'
import { useConsult } from '../consult/use-consult'
import { usePeerSession } from '../consult/use-peer-session'
import type { ComposerHandle } from '../composer/composer-types'
import { useChatSessionErrorActions } from './use-chat-session-error-actions'
import { useLiveChatAgent } from './use-live-chat-agent'

export type ChatSessionWiringInput = {
  tabId: string
  sessionId: string
  target: RuntimeClientTarget
  /** The harness the tab was opened with; the chat's own, after a switch, comes from its status. */
  agent: AgentType
  isVisible: boolean
  isFocusedGroup: boolean
  avatar?: AvatarChatMount
  focusRequest?: number
  /** The element around the chat, and the composer inside it, which focus follows. */
  rootRef: RefObject<HTMLDivElement | null>
  composerRef: RefObject<ComposerHandle | null>
}

/**
 * A chat tab's session: the controller built the way the app always has, with its launch, host
 * holds, queue, notices and peer standing. Every view of the chat reads and acts through it.
 */
export function useChatSessionWiring(input: ChatSessionWiringInput) {
  const { tabId, sessionId, target, isVisible, isFocusedGroup, avatar, rootRef, composerRef } =
    input
  const agent = useLiveChatAgent(sessionId, target, input.agent)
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
    avatarThread: avatar !== undefined,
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

  const executionHostId = executionHostIdForStructuredTarget(target)
  const agentLabel = structuredAgentLabel(agent, executionHostId)
  const agentStatus = useHostPluginAgentStatus(target, agent, { hold: isVisible })
  const stopControls = nativeChatStructuredStopControls(controller, hostExecution.stopping)
  const { composerError, reportComposerError } = useNativeChatComposerError(
    controller.commandRefusalCauses
  )
  const hostOutage = useNativeChatHostOutage(target)
  const hostNotice = useNativeChatHostOutageNotice(hostOutage)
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

  const promptsUnanswerable = pendingPromptsAllUnanswerableHere(controller.prompts)
  // Otherwise the chat can't be read, or a footer that takes no message stands there.
  const composerOffered = !readFailedFinally && !peer && !agentStatus
  // a peer session takes no messages, so nothing may pull focus to a composer it doesn't have
  const composerReady = (controller.prompts.length === 0 || promptsUnanswerable) && composerOffered
  useNativeChatComposerRevealFocus({
    tabId,
    rootRef,
    composerRef: composerFocus,
    isVisible,
    isFocusedGroup,
    composerReady: composerReady && install.slot.kind !== 'install'
  })

  const focusRequest = (avatar?.focusRequest ?? 0) + (input.focusRequest ?? 0)
  useEffect(() => {
    if (focusRequest > 0) {
      composerRef.current?.focus()
    }
  }, [composerRef, focusRequest])

  const errorActions = useChatSessionErrorActions({
    tabId,
    sessionId,
    agent,
    target,
    ownerWorktreeId,
    retryLaunch: provisionalLaunch.lifecycle === 'failed' ? provisionalLaunch.retry : undefined
  })

  return {
    agent,
    agentLabel,
    agentStatus,
    ownerWorktreeId,
    paneKey,
    provisionalLaunch,
    hostExecution,
    controller,
    queue,
    stopControls,
    reportComposerError,
    deliveryNotices,
    notices,
    hostOutage,
    hostPermission,
    hostHeld,
    install,
    peer,
    refreshPeer,
    consult,
    readFailedFinally,
    composerOffered,
    composerReady,
    composerFocus,
    errorActions
  }
}

export type ChatSessionWiring = ReturnType<typeof useChatSessionWiring>
