import { useContext, useLayoutEffect, useMemo, useRef, type MutableRefObject } from 'react'
import type { AgentSessionSlashCommand } from '../../../src/shared/agent-session-wire'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import type { MobileNativeChatTab } from './mobile-native-chat-eligibility'
import {
  relayedAgentSessionHostSupport,
  type StructuredAgentSessionHostSupport
} from './mobile-structured-agent-session-host-support'
import { useMobileNativeChatAskDismiss } from './use-mobile-native-chat-ask-dismiss'
import { useMobileNativeChatDrafts } from './use-mobile-native-chat-drafts'
import { useMobileNativeChatFileSearch } from './use-mobile-native-chat-file-search'
import { useMobileNativeChatMessageSend } from './use-mobile-native-chat-message-send'
import { mobileNativeChatStreamPreview } from './mobile-native-chat-streaming-gate'
import { useMobileNativeChatSessionOptionController } from './use-mobile-native-chat-session-option-controller'
import { useMobileNativeChatSessionLane } from './use-mobile-native-chat-session-lane'
import {
  prefixedNativeChatText,
  useMobileStructuredNativeChatSendBridge
} from './use-mobile-structured-native-chat-send-bridge'
import { useMobileNativeChatPrompts } from './use-mobile-native-chat-prompts'
import { useNativeChatAcceptedAction } from './use-native-chat-action-outcomes'
import { useThrottledLatestValue } from './use-throttled-latest-value'
import type { MobileNativeChatController } from './mobile-native-chat-controller-contract'
import { useMobileBridgeChatPromptWrites } from './use-mobile-bridge-chat-prompt-writes'
import { useMobileNativeChatActiveResolution } from './use-mobile-native-chat-active-resolution'
import { useMobileNativeChatPromptCards } from './use-mobile-native-chat-prompt-cards'
import { mobileNativeChatScopeKey } from './mobile-native-chat-scope-key'
import { useMobileHostAgentFeed } from './use-mobile-host-agent-feed'
import { useMobileAgentHostId, useMobilePluginAgentName } from './use-mobile-plugin-agent'
import { mobilePluginAgentUnavailable } from './mobile-plugin-agent-unavailable'
import { useMobileChatHostName } from './mobile-chat-host-name'
import { useMobileStructuredSessionLiveAgent } from './use-mobile-structured-session-live-agent'
import { useMobileChatOutbox } from './use-mobile-chat-outbox'
import { useMobileChatTranscriptSnapshot } from './use-mobile-chat-transcript-snapshot'
import { useHostDescriptor } from '../transport/host-descriptor-store'
import { WorkspaceServerContext } from '../transport/workspace-server-context'

export type { MobileNativeChatController } from './mobile-native-chat-controller-contract'

const NATIVE_CHAT_STREAM_THROTTLE_MS = 50

/** Owns mobile native-chat state and teardown outside the already dense session
 *  route. The route remains responsible only for choosing and rendering the view. */
export function useMobileNativeChatController(args: {
  client: RpcClient | null
  hostId: string
  worktreeId: string
  activeSessionTab: MobileNativeChatTab | null
  activeSessionTabId: string | null
  activeHandleRef: MutableRefObject<string | null>
  deviceTokenRef: MutableRefObject<string | null>
  nativeChatTranscriptIsLocalReadable: boolean
  nativeChatInputLeaseReady: boolean
  /** Live socket state; the lease collapses on disconnect but one render later. */
  connState: ConnectionState
  /** Host capability fact from the shared runtime status probe. */
  agentSessionHostSupport?: StructuredAgentSessionHostSupport | null
  /** Forwarded to the session lane, a refusal's cause with it. */
  onSendError: Parameters<typeof useMobileNativeChatSessionLane>[0]['onSendError']
  /** Retires a held failure banner. Any accepted chat write clears it — a delivered
   *  answer or permission reply must not sit under a stale "not sent". */
  onSendResolved: () => void
  /** The avatar's thread, which reads across its refreshes. */
  avatarThread?: boolean
}): MobileNativeChatController {
  const {
    client,
    hostId,
    worktreeId,
    activeSessionTab,
    activeSessionTabId,
    activeHandleRef,
    deviceTokenRef,
    nativeChatInputLeaseReady,
    connState,
    agentSessionHostSupport: executionHostSupport = null,
    onSendError,
    onSendResolved,
    avatarThread = false
  } = args
  const relay = useContext(WorkspaceServerContext)
  const relayed = relay !== undefined
  const desktopCapabilities = relay?.desktopCapabilities
  const agentSessionHostSupport = useMemo(
    () =>
      relayed && executionHostSupport
        ? relayedAgentSessionHostSupport(executionHostSupport, desktopCapabilities)
        : executionHostSupport,
    [desktopCapabilities, executionHostSupport, relayed]
  )
  const {
    activeChatAgent,
    activeChatAgentRef,
    activeChatResolution,
    activeChatSessionId,
    activeChatStructured,
    activeTabAgentWorking,
    isTabChatView,
    setTabView,
    nativeChatStatus,
    showNativeChat,
    showNativeChatRef,
    sourceIdentity,
    streamIdentity,
    streamScopeKey,
    toggleTabChatView
  } = useMobileNativeChatActiveResolution(args)
  // A chat can change harness after its tab was made, so the host's live answer outranks the tab.
  const chatAgent = useMobileStructuredSessionLiveAgent({
    client,
    sessionId: activeChatStructured ? activeChatSessionId : null,
    enabled:
      activeChatStructured &&
      connState === 'connected' &&
      (agentSessionHostSupport?.statusFeed === true ||
        agentSessionHostSupport?.switchHarness === true),
    tabAgent: activeChatAgent
  })
  const hostName = useHostDescriptor(hostId)?.machineName ?? 'this host'
  const chatHostName = useMobileChatHostName(hostName)
  // A relayed server has no agents provider above its screens, so the session keeps its list current.
  const hostAgents = useMobileHostAgentFeed(
    client,
    hostId,
    (activeChatStructured || relay !== undefined) && agentSessionHostSupport?.pluginAgents === true
  )
  const agentHostId = useMobileAgentHostId(hostId)
  const pluginAgentName = useMobilePluginAgentName(chatAgent, agentHostId)
  const agentUnavailable = mobilePluginAgentUnavailable({
    agent: chatAgent,
    name: pluginAgentName ?? chatAgent ?? '',
    hostName: chatHostName,
    snapshot: activeChatStructured ? hostAgents : null
  })

  // The lane runs before the drafts hook (fixed hook order); Edit's composer
  // append reaches the drafts state through this ref, set below once they exist.
  // Until the drafts mount, nothing is copied, so Edit deletes nothing.
  const appendComposerTextRef = useRef<(text: string) => boolean>(() => false)
  const skillCatalogRef = useRef<readonly AgentSessionSlashCommand[] | undefined>(undefined)
  const promptScopeKey = mobileNativeChatScopeKey(hostId, worktreeId, activeSessionTabId)
  const { structuredSession: structuredNativeChat, session: nativeChatSession } =
    useMobileNativeChatSessionLane({
      client,
      structured: activeChatStructured,
      agent: chatAgent,
      resolvedAgent: activeChatResolution?.agent ?? null,
      transcriptPath: activeChatResolution?.transcriptPath ?? null,
      sessionId: activeChatSessionId,
      agentHostId,
      sourceIdentity,
      draftKey: promptScopeKey,
      queueSettingsClient: relay?.desktopClient ?? client,
      enabled: showNativeChat,
      connState,
      hostSupport: agentSessionHostSupport,
      skillCatalogRef,
      appendComposerTextRef,
      onSendError,
      onActionResolved: onSendResolved,
      avatarThread
    })
  const {
    composerText: chatComposerText,
    setComposerText: setChatComposerText,
    getComposerEditGeneration: getChatComposerEditGeneration,
    appendComposerText,
    pending: chatPending,
    imagePreviewsByMessageId: chatImagePreviewsByMessageId,
    captureSendOrigin,
    readSeededLaunchDraft,
    readSeededLaunchDraftSeed,
    clearDraftForSend,
    captureDraftClear: captureChatDraftClear,
    restoreRejectedDraft,
    acceptSend,
    holdUnconfirmedSend
  } = useMobileNativeChatDrafts({
    hostId,
    worktreeId,
    tabId: activeSessionTabId,
    sessionId: activeChatSessionId,
    messages: nativeChatSession.messages,
    launchDraft: activeSessionTab?.launchDraft ?? null,
    launchDraftCreatedAt: activeSessionTab?.launchDraftCreatedAt ?? null,
    // Why: pass the raw draft plus this flag rather than nulling it off-chat —
    // a null is indistinguishable from a host retraction, and peeking at the
    // terminal view would permanently decline the prefill.
    chatActive: showNativeChat,
    transcriptLoading: nativeChatSession.transcriptLoading,
    transcriptSettled: nativeChatSession.status === 'ready'
  })

  // Deliberately not gated on the chat view being visible: the streaming gate
  // has to tell "hidden mid-turn" from "the turn ended".
  const nativeChatStreamLive = activeChatStructured
    ? structuredNativeChat.isWorking
    : activeTabAgentWorking
  const nativeChatAgentWorking =
    nativeChatStreamLive && (activeChatStructured || activeChatResolution != null)
  const storedChat = useMobileChatTranscriptSnapshot({
    hostId,
    worktreeId,
    sessionId: activeChatSessionId,
    enabled: showNativeChat && connState !== 'auth-failed',
    connected: connState === 'connected',
    settled: !nativeChatAgentWorking,
    session: nativeChatSession
  })
  // Throttle the streaming bubble: OpenCode emits a status frame per streamed
  // part, and each one re-renders and re-parses the whole accumulated markdown.
  const nativeChatStreamingText = useThrottledLatestValue(
    activeChatStructured
      ? undefined
      : mobileNativeChatStreamPreview(nativeChatStatus, nativeChatAgentWorking),
    NATIVE_CHAT_STREAM_THROTTLE_MS
  )
  const {
    permission: legacyNativeChatPermission,
    question: legacyQuestion,
    detectedAsk: nativeChatDetectedAsk,
    ask: nativeChatAskPrompt
  } = useMobileNativeChatPrompts({
    enabled: activeChatResolution != null && !activeChatStructured,
    status: nativeChatStatus,
    messages: nativeChatSession.messages,
    transcriptLoading: nativeChatSession.transcriptLoading
  })
  // A never-read transcript cannot prove that a dismissed prompt cleared.
  const nativeChatTranscriptSettled =
    nativeChatSession.status === 'ready' ||
    (nativeChatSession.status === 'error' && nativeChatSession.messages.length > 0)
  const askDismissal = useMobileNativeChatAskDismiss({
    ask: nativeChatAskPrompt,
    detectedAsk: nativeChatDetectedAsk,
    scopeKey: promptScopeKey,
    sessionKey: activeChatSessionId,
    observing: showNativeChat && (nativeChatDetectedAsk != null || nativeChatTranscriptSettled)
  })

  // Every chat write gates on both: the lease proves the input floor is ours, and
  // `connState` collapses a render before the lease does on disconnect.
  const inputSendable = activeChatStructured
    ? client != null && activeChatSessionId != null && connState === 'connected'
    : nativeChatInputLeaseReady && connState === 'connected'

  const {
    answerAsk: handleNativeChatAnswerAsk,
    cancelAsk: handleNativeChatCancelAsk,
    respondPermission: legacyHandleNativeChatRespondPermission,
    stop: handleNativeChatStop
  } = useMobileBridgeChatPromptWrites({
    client,
    enabled: inputSendable && !activeChatStructured,
    handleRef: activeHandleRef,
    deviceTokenRef,
    agentRef: activeChatAgentRef,
    sessionId: activeChatSessionId,
    streamIdentity,
    onSendError
  })

  const nativeChatFiles = useMobileNativeChatFileSearch({ client, worktreeId })

  // Why: the send seam reports outgoing catalog commands to session-option
  // tracking, but the options hook needs the seam's dispatcher — a ref breaks
  // the cycle without re-creating the send callbacks per snapshot.
  const recordSessionOptionCommandRef = useRef<(command: string) => void>(() => {})

  const {
    sendWithOutcome: handleNativeChatSendWithOutcome,
    sendQueued: handleNativeChatSendQueued,
    answerQuestion: legacyHandleNativeChatQuestionAnswer,
    dispatchCommand: handleNativeChatDispatchCommand
  } = useMobileNativeChatMessageSend({
    client,
    enabled: inputSendable && !activeChatStructured,
    handleRef: activeHandleRef,
    deviceTokenRef,
    agentRef: activeChatAgentRef,
    commandSendRef: recordSessionOptionCommandRef,
    captureSendOrigin,
    readSeededLaunchDraftSeed,
    clearDraftForSend,
    restoreRejectedDraft,
    acceptSend,
    holdUnconfirmedSend,
    onSendError
  })

  const structuredNativeChatSend = useMobileStructuredNativeChatSendBridge({
    agent: chatAgent ?? undefined,
    sendStructured: structuredNativeChat.sendWithOutcome,
    captureSendOrigin,
    clearDraftForSend,
    restoreRejectedDraft,
    onSendError
  })

  const chatOffline = showNativeChat && connState !== 'connected' && connState !== 'auth-failed'
  const chatOutbox = useMobileChatOutbox({
    key: showNativeChat && connState !== 'auth-failed' ? promptScopeKey : null,
    offline: chatOffline,
    canDrain:
      showNativeChat &&
      inputSendable &&
      agentUnavailable === null &&
      nativeChatSession.status === 'ready' &&
      (activeChatStructured ||
        (!nativeChatDetectedAsk && !legacyNativeChatPermission && !legacyQuestion)),
    sessionId: activeChatSessionId,
    send: activeChatStructured
      ? structuredNativeChatSend.sendWithOutcome
      : handleNativeChatSendWithOutcome,
    replay: (entry) =>
      activeChatStructured
        ? structuredNativeChat.sendWithOutcome(
            prefixedNativeChatText(entry.text, entry.prefix),
            entry.attachments?.flatMap((item) => (item.kind === 'file' ? [] : [item.previewUri])),
            undefined,
            entry.attachments
          )
        : handleNativeChatSendQueued(entry.text, entry.attachments),
    appendDraft: appendComposerText,
    onSendError
  })

  const { nativeChatSessionOptions, recordCommand: recordNativeChatSessionOptionCommand } =
    useMobileNativeChatSessionOptionController({
      client,
      activeChatStructured,
      activeSessionTabId,
      agent: chatAgent,
      dispatchCommand: handleNativeChatDispatchCommand,
      hostId,
      isTabChatView,
      isWorking: nativeChatAgentWorking,
      reportedModel: activeSessionTab?.agentStatus?.model ?? null,
      modelSwitchCommand: activeSessionTab?.agentStatus?.modelSwitchCommand,
      structured: {
        optionPickerRequest: structuredNativeChat.optionPickerRequest,
        conversationCommands: structuredNativeChat.conversationCommands,
        snapshot: structuredNativeChat.optionSnapshot,
        pendingId: structuredNativeChat.pendingOptionId,
        setOption: structuredNativeChat.setStructuredOption,
        invokeAction: structuredNativeChat.invokeStructuredOption
      },
      harness: {
        rosterChanges: hostAgents?.rosterChanges,
        hostSupport: agentSessionHostSupport,
        hostName,
        sessionId: activeChatSessionId,
        switchHarness: structuredNativeChat.switchHarness,
        messageAgent: structuredNativeChat.messageAgent,
        pickMessageAgent: structuredNativeChat.pickMessageAgent,
        onNotice: onSendError
      },
      toggleTabChatView,
      worktreeId
    })
  useLayoutEffect(() => {
    recordSessionOptionCommandRef.current = recordNativeChatSessionOptionCommand
    appendComposerTextRef.current = appendComposerText
  }, [appendComposerText, recordNativeChatSessionOptionCommand])
  // Card actions retire the route's held failure banner too, not just sends.
  const answerAsk = useNativeChatAcceptedAction(handleNativeChatAnswerAsk, onSendResolved)
  const cancelAsk = useNativeChatAcceptedAction(handleNativeChatCancelAsk, onSendResolved)
  const promptCards = useMobileNativeChatPromptCards({
    terminal: {
      permission: legacyNativeChatPermission,
      question: legacyQuestion,
      waitStartedAt: nativeChatStatus?.stateStartedAt ?? null,
      scopeKey: promptScopeKey,
      sessionKey: streamIdentity,
      observing: showNativeChat && !activeChatStructured && nativeChatStatus != null,
      respondPermission: legacyHandleNativeChatRespondPermission,
      answerQuestion: legacyHandleNativeChatQuestionAnswer
    },
    structured: activeChatStructured ? structuredNativeChat : null,
    onSendResolved
  })

  const { consultActions, peerSession } = structuredNativeChat
  const usageLimitContinuation = activeChatStructured
    ? structuredNativeChat.usageLimitContinuation
    : null
  const structuredConsult = useMemo(
    () => ({ actions: consultActions, peerSession }),
    [consultActions, peerSession]
  )

  return {
    isTabChatView,
    setTabView,
    toggleTabChatView,
    ...(activeChatStructured && structuredNativeChat.promptSuggestion
      ? { nativeChatPromptSuggestion: structuredNativeChat.promptSuggestion }
      : {}),
    showNativeChat,
    showNativeChatRef,
    nativeChatAgent: chatAgent,
    nativeChatHostId: hostId,
    nativeChatAgentUnavailable: agentUnavailable,
    chatComposerText,
    setChatComposerText,
    getChatComposerEditGeneration,
    captureChatDraftClear,
    chatPending,
    chatImagePreviewsByMessageId: activeChatStructured
      ? structuredNativeChat.imagePreviewsByMessageId
      : chatImagePreviewsByMessageId,
    nativeChatSession: storedChat.session,
    nativeChatSavedAt: storedChat.savedAt,
    nativeChatSkillCatalogRef: skillCatalogRef,
    /** Structured lane: drives the per-turn status row and live tool progress. */
    nativeChatStructured: activeChatStructured,
    nativeChatVisualSource: activeChatStructured ? structuredNativeChat.visualSource : null,
    nativeChatAttachmentSource:
      activeChatStructured && agentSessionHostSupport?.attachmentRanges === true
        ? structuredNativeChat.visualSource
        : null,
    nativeChatItemSource:
      activeChatStructured && agentSessionHostSupport?.itemDetail === true
        ? structuredNativeChat.visualSource
        : null,
    ...(activeChatStructured &&
    agentSessionHostSupport?.projectKnowledge &&
    structuredNativeChat.visualSource
      ? { nativeChatKnowledgeSource: structuredNativeChat.visualSource }
      : {}),
    ...(activeChatStructured &&
    agentSessionHostSupport?.candidateCheckpoints &&
    structuredNativeChat.visualSource
      ? {
          nativeChatCandidateSource: {
            ...structuredNativeChat.visualSource,
            candidateExports: agentSessionHostSupport.candidateExports === true,
            candidateObjective: agentSessionHostSupport.candidateObjective === true
          }
        }
      : {}),
    nativeChatTurnBehavior: agentSessionHostSupport?.turnBehavior === true,
    ...(activeChatStructured && structuredNativeChat.rewindUndoSource
      ? { nativeChatRewindUndoSource: structuredNativeChat.rewindUndoSource }
      : {}),
    ...(activeChatStructured && structuredNativeChat.rewind
      ? {
          nativeChatRewind: {
            ...structuredNativeChat.rewind,
            unavailable: chatOutbox.idle
              ? structuredNativeChat.rewind.unavailable
              : 'Wait for the phone outbox before rewinding.',
            run: (itemId) =>
              chatOutbox.runWhenIdle(
                () => structuredNativeChat.rewind?.run(itemId) ?? Promise.resolve()
              )
          }
        }
      : {}),
    ...(activeChatStructured && structuredNativeChat.interruptedContinue
      ? {
          nativeChatInterruptedContinue: {
            ...structuredNativeChat.interruptedContinue,
            run: () =>
              chatOutbox.runWhenIdle(
                () => structuredNativeChat.interruptedContinue?.run() ?? Promise.resolve()
              )
          }
        }
      : {}),
    nativeChatConsult: activeChatStructured ? structuredConsult : null,
    nativeChatDecisions: activeChatStructured ? structuredNativeChat.decisions : null,
    nativeChatAgentWorking,
    ...(usageLimitContinuation
      ? {
          nativeChatUsageLimitContinuation: {
            busy: usageLimitContinuation.busy || !inputSendable || !chatOutbox.idle,
            continue: () => chatOutbox.runWhenIdle(usageLimitContinuation.continue)
          }
        }
      : {}),
    nativeChatTurnIndicator: activeChatStructured ? structuredNativeChat.turnIndicator : null,
    nativeChatWorkingStartedAt: activeChatStructured ? structuredNativeChat.workingStartedAt : null,
    nativeChatSettledTurns: activeChatStructured ? structuredNativeChat.settledTurns : null,
    nativeChatTurnJournal: activeChatStructured ? structuredNativeChat.turnJournal : null,
    nativeChatReceipts: activeChatStructured ? structuredNativeChat.receipts : null,
    nativeChatLatestWorkflow: activeChatStructured
      ? structuredNativeChat.latestWorkflow
      : undefined,
    nativeChatActionablePromptIds: structuredNativeChat.actionablePromptIds,
    // Only the structured lane names a refusal's cause; the bridge lane's starved ones drop none.
    nativeChatCommandRefusalCauses: structuredNativeChat.commandRefusalCauses,
    // A host that stops what the chat has in flight takes Stop before the agent opens a turn.
    nativeChatCanStop: activeChatStructured
      ? structuredNativeChat.turnId !== null ||
        (agentSessionHostSupport?.conversationStop === true && structuredNativeChat.isWorking)
      : nativeChatAgentWorking,
    ...(activeChatStructured &&
    structuredNativeChat.turnId &&
    !structuredNativeChat.turnIndicator.stopping
      ? {
          nativeChatFollowUpChoices:
            agentSessionHostSupport?.phoneConversationControl === true &&
            agentSessionHostSupport.queuedMessages
        }
      : {}),
    nativeChatStreamingText,
    nativeChatStreamLive,
    nativeChatStreamScopeKey: streamScopeKey,
    ...promptCards,
    nativeChatAsk:
      !activeChatStructured && (askDismissal.showAsk || askDismissal.collapsedAsk)
        ? nativeChatAskPrompt
        : null,
    nativeChatAskKey: askDismissal.askKey,
    dismissNativeChatAsk: askDismissal.dismissAsk,
    collapseNativeChatAsk: askDismissal.collapseAsk,
    nativeChatCollapsedPrompt: askDismissal.collapsedAsk ?? promptCards.nativeChatCollapsedPrompt,
    handleNativeChatAnswerAsk: answerAsk,
    handleNativeChatCancelAsk: cancelAsk,
    handleNativeChatStop: activeChatStructured ? structuredNativeChat.cancel : handleNativeChatStop,
    // The inactive lane's session is starved of identity, so its cards stay empty.
    nativeChatQueued: structuredNativeChat.queued,
    nativeChatBackgroundTasks: activeChatStructured ? structuredNativeChat.backgroundTasks : null,
    ...nativeChatFiles,
    nativeChatOffline: chatOffline,
    nativeChatOutbox: chatOutbox,
    handleNativeChatSend: async (text, images) =>
      (await chatOutbox.send(text, images)) !== 'rejected',
    handleNativeChatSendWithOutcome: chatOutbox.send,
    readSeededLaunchDraft,
    nativeChatSessionOptions,
    // A terminal-backed chat pastes images into the agent's own input instead.
    nativeChatAcceptsImages: !activeChatStructured || structuredNativeChat.acceptsImages
  }
}
