import { useCallback, useMemo, useRef, useState } from 'react'
import { encodeNativeChatTranscriptIdentity } from '../../../src/shared/native-chat-transcript-retention'
import { projectStructuredAgentSessionMessages } from '../../../src/shared/structured-agent-session-message-projection'
import {
  projectStructuredQuestionMessages,
  structuredQuestionTranscript
} from '../../../src/shared/structured-agent-question-projection'
import { withNativeChatCutTurnNotices } from '../../../src/shared/native-chat-cut-turn-notice'
import { agentSessionTranscriptRows } from '../../../src/shared/agent-session-context-clear'
import { tuiAgentDisplayName } from '../../../src/shared/tui-agent-display-names'
import { isStructuredAgentSessionMainAgentWorking } from '../../../src/shared/structured-agent-session-main-agent-working'
import { isFinalAgentSessionReadRefusal } from '../../../src/shared/structured-agent-session-read-refusal'
import {
  isStructuredAgentSessionThinking,
  runningStructuredAgentSessionTurnId,
  structuredAgentSessionHostSaysWorking
} from '../../../src/shared/structured-agent-session-live-turn'
import { selectStructuredAgentTurnActivity } from '../../../src/shared/native-chat-turn-activity'
import {
  actionableStructuredApproval,
  actionableStructuredQuestion
} from './mobile-structured-actionable-prompt'
import {
  projectStructuredPermission,
  projectStructuredQuestion
} from './mobile-structured-agent-prompts'
import type {
  MobileStructuredAgentSessionArgs,
  StructuredMobileSession
} from './mobile-structured-agent-session-contract'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import { useMobileStructuredAgentState } from './use-mobile-structured-agent-state'
import { useMobileStructuredStopPress } from './use-mobile-structured-stop-press'
import { useMobileStructuredSessionHostStopping } from './use-mobile-structured-session-host-stopping'
import { useMobileStructuredPromptResponses } from './use-mobile-structured-prompt-responses'
import { useMobileStructuredAgentOptions } from './use-mobile-structured-agent-options'
import { useMobileStructuredSessionOptionStamp } from './use-mobile-structured-session-option-stamp'
import { useMobileStructuredAgentTurnTiming } from './use-mobile-structured-agent-turn-timing'
import {
  pendingStructuredPromptIdentity,
  requestMobileStructuredAgentSessionCancel
} from './mobile-structured-agent-session-cancel'
import { useMobileStructuredAgentMutate } from './use-mobile-structured-agent-mutation'
import { agentStopDisplayStatus } from '../../../src/shared/agent-stop-display-status'
import {
  mobileStructuredSendQueues,
  useMobileStructuredSendWithOutcome
} from './use-mobile-structured-send-with-outcome'
import { useMobileStructuredQueuedMessageControls } from './use-mobile-structured-queued-message-controls'
import { useMobileStructuredBackgroundTasks } from './use-mobile-structured-background-tasks'
import { useMobileStructuredSends } from './use-mobile-structured-sends'
import { sharedSkillRefsForSend } from './mobile-shared-skill-send-refs'
import {
  createMobileConsultActions,
  type MobileConsultActions
} from './mobile-native-chat-consult-actions'
import {
  requestMobileHarnessSwitch,
  type MobileHarnessSwitchMode
} from './mobile-native-chat-harness-switch'
import { useMobileUsageLimitContinuation } from './use-mobile-usage-limit-continuation'
import { useMobileChatRewind } from './use-mobile-chat-rewind'
import { useMobileInterruptedContinue } from './use-mobile-interrupted-continue'
import { isActionableStructuredAgentSessionPrompt } from '../../../src/shared/structured-agent-session-live-turn'
import type { NativeChatTaskPrompt } from '../../../src/shared/native-chat-task-roster'

export function useMobileStructuredAgentSession(
  args: MobileStructuredAgentSessionArgs
): StructuredMobileSession {
  const {
    agent,
    appendComposerText,
    client,
    queueSettingsClient,
    connected,
    sessionId,
    draftKey,
    sourceIdentity = '',
    enabled,
    onActionResolved,
    onSendError,
    hostSupport,
    skillCatalogRef
  } = args
  // Only a host that queues sends gets the delivery field; any host's published cards show.
  const queueCapable = hostSupport?.queuedMessages === true
  // A /compact waits in line only where its card renders.
  const commandsWait = queueCapable && hostSupport?.queuedCommands === true
  const promptCancelSupported = hostSupport?.promptCancel ?? null
  const hostAnswersRepeatedStops = hostSupport?.quietRepeatedStop ?? null
  const hostStopsConversation = hostSupport?.conversationStop ?? null
  const sessionKey = encodeNativeChatTranscriptIdentity([sourceIdentity, agent, sessionId])
  const messageScope = encodeNativeChatTranscriptIdentity([sourceIdentity, sessionId])
  const [pick, setPick] = useState<{ scope: string; agent: string } | null>(null)
  const activePick = pick?.scope === messageScope ? pick : null
  const pickMessageAgent = useCallback(
    (agent: string | null) => {
      setPick(agent ? { scope: messageScope, agent } : null)
    },
    [messageScope]
  )
  // The prompt the person chose from the task strip, in this chat; any other prompt is answered first-come.
  const [focus, setFocus] = useState<{ sessionKey: string; promptId: string } | null>(null)
  const focusedPromptId = focus?.sessionKey === sessionKey ? focus.promptId : null
  const focusPrompt = useCallback(
    (promptId: string) => setFocus({ sessionKey, promptId }),
    [sessionKey]
  )
  const commandPendingRef = useRef(false)
  // Against a host that predates the quiet repeated Stop, a Stop of a turn still being stopped joins it.
  const inFlightStopsRef = useRef(new Map<string, Promise<boolean>>())
  const stateArgs = { client, sessionId, sessionKey, enabled, connected }
  const {
    state,
    stateRef,
    promptSuggestion,
    queuedMessages,
    queuePause,
    olderPages,
    loadEarlier,
    refresh
  } = useMobileStructuredAgentState(stateArgs)

  const mutate = useMobileStructuredAgentMutate({
    client,
    sessionId,
    enabled,
    stateRef,
    onSendError,
    ...(agent ? { agentName: tuiAgentDisplayName(agent) ?? agent } : {})
  })

  const optionStamp = useMobileStructuredSessionOptionStamp({
    client,
    sessionId,
    enabled: enabled && connected && hostSupport?.statusFeed === true
  })
  const options = useMobileStructuredAgentOptions({
    agent,
    client,
    sessionId,
    enabled,
    fence: state.fence,
    mutate,
    optionStamp,
    hostSupport
  })
  const { conversationCommands, invokeStructuredOption, optionSnapshot, setStructuredOption } =
    options
  // Stable across renders, or the send callback is rebuilt on every streamed frame.
  const sendController = useMemo(
    () => ({
      snapshot: optionSnapshot,
      setOption: setStructuredOption,
      invokeAction: invokeStructuredOption,
      conversationCommands
    }),
    [conversationCommands, invokeStructuredOption, optionSnapshot, setStructuredOption]
  )

  const { groupedDraft, respondPermission, respondQuestion } = useMobileStructuredPromptResponses({
    stateRef,
    sessionKey,
    mutate,
    ...(hostSupport?.needsYouChatPrompts && enabled && client && sessionId
      ? { needsYou: { client, sessionId, epoch: state.epoch } }
      : {}),
    questionAnswersSupported: hostSupport?.questionAnswers ?? null,
    onSendError,
    focusedPromptId
  })

  // What the transcript reads, as desktop does: the journal since the latest /clear, plus the one
  // notice a cut turn with no row gets.
  const transcriptItems = useMemo(
    () =>
      withNativeChatCutTurnNotices(agentSessionTranscriptRows(state.items), {
        agentName: agent ? (tuiAgentDisplayName(agent) ?? agent) : undefined
      }),
    [agent, state.items]
  )
  const sends = useMobileStructuredSends({
    sessionKey,
    cursor: state.cursor,
    submissions: state.submissions,
    queuedMessages,
    onSendError
  })
  const messages = useMemo(
    // A message the host recorded and then rejected stays where it was sent, as not sent.
    () =>
      projectStructuredAgentSessionMessages(
        transcriptItems,
        sends.optimistic,
        state.submissions,
        projectStructuredQuestionMessages
      ),
    [transcriptItems, sends.optimistic, state.submissions]
  )
  const turnId = runningStructuredAgentSessionTurnId(state)
  const turnTiming = useMobileStructuredAgentTurnTiming(
    { ...state, items: transcriptItems },
    turnId
  )
  const activityText =
    selectStructuredAgentTurnActivity(state.items, turnId, state.activity)?.text ?? null
  const thinking = isStructuredAgentSessionThinking(state)
  // The host's answer counts only the agent running now; an older host gives none.
  const isWorking = structuredAgentSessionHostSaysWorking(state.working, () =>
    isStructuredAgentSessionMainAgentWorking(turnId, state.submissions, state.fence)
  )
  const backgroundTasks = useMobileStructuredBackgroundTasks({
    sessionKey,
    state,
    turnId,
    connected,
    mutate
  })
  const hostStopping = useMobileStructuredSessionHostStopping({
    client,
    sessionId,
    enabled: enabled && connected && hostSupport?.statusFeed === true
  })
  // The host's word, bridged by this phone's own press until its Stop event lands.
  const stopPress = useMobileStructuredStopPress(sessionKey)
  const stopping =
    agentStopDisplayStatus({
      working: isWorking,
      hostStopping,
      stopPressed: stopPress.pressed
    }) === 'stopping'
  const stopRequestInFlight = isWorking && stopPress.pressed
  const sendsSkillRefs = hostSupport?.sharedSkills === true && hostSupport.sendSkills === true
  const skillRefs = useCallback(
    (text: string) =>
      sendsSkillRefs ? sharedSkillRefsForSend(text, skillCatalogRef?.current) : [],
    [sendsSkillRefs, skillCatalogRef]
  )
  const consultServed = hostSupport?.consult === true
  const leadSessionId = options.peerSession?.leadSessionId ?? sessionId
  const servesAsPeer = options.peerSession != null
  const { refreshPeerSession } = options
  const consultActions = useMemo<MobileConsultActions | null>(() => {
    if (!consultServed || !client || !sessionId || !leadSessionId) {
      return null
    }
    const actions = createMobileConsultActions({
      client,
      sessionId,
      leadSessionId,
      fence: () => stateRef.current.fence
    })
    if (!servesAsPeer) {
      return actions
    }
    return {
      ...actions,
      startFresh: async (peerKey) => {
        const outcome = await actions.startFresh(peerKey)
        if (outcome.status === 'accepted') {
          refreshPeerSession()
        }
        return outcome
      }
    }
  }, [client, consultServed, leadSessionId, refreshPeerSession, servesAsPeer, sessionId, stateRef])
  const conversationBusy =
    isWorking ||
    stopping ||
    turnId !== null ||
    sends.optimistic.length > 0 ||
    backgroundTasks.view.isMonitoring ||
    actionableStructuredApproval(state) !== null ||
    actionableStructuredQuestion(state) !== null
  const rewind = useMobileChatRewind({
    draftKey: draftKey ?? null,
    sessionKey,
    supported: hostSupport ? hostSupport.phoneConversationControl === true : null,
    connected: enabled && connected,
    busy: conversationBusy || servesAsPeer,
    state,
    items: transcriptItems,
    ...(hostSupport?.itemDetail && client && sessionId
      ? { itemSource: { client, sessionId } }
      : {}),
    mutate,
    refresh,
    reportError: onSendError,
    ...(onActionResolved ? { onAccepted: onActionResolved } : {})
  })
  const interruptedContinue = useMobileInterruptedContinue({
    client,
    sessionId,
    sessionKey,
    supported: hostSupport ? hostSupport.phoneConversationControl === true : null,
    connected: enabled && connected,
    busy: conversationBusy || servesAsPeer || Boolean(queuedMessages?.length),
    items: transcriptItems,
    submissions: state.submissions,
    reportError: onSendError,
    refresh
  })
  const sendWithOutcome = useMobileStructuredSendWithOutcome({
    agent,
    client,
    sessionId,
    enabled,
    queueCapable,
    ...(hostSupport?.phoneConversationControl
      ? { queueSettingsClient: queueSettingsClient ?? client }
      : {}),
    commandsWait,
    stateRef,
    stopping,
    accept: sends.accept,
    hold: sends.hold,
    commandPending: commandPendingRef,
    controller: sendController,
    onSendError,
    sendOptions: hostSupport?.sendOptions === true ? options.sendSelection : undefined,
    queuedAgent: activePick?.agent,
    queuedAgentSupported: hostSupport?.queuedAgent === true,
    clearMessagePick: () => setPick((current) => (current === activePick ? null : current)),
    skillRefs,
    // a peer's tab has no composer; its own sends never route to the chat it serves
    consult: options.peerSession ? null : consultActions,
    blocksSend: rewind.blocksSend
  })
  const turnIndicator = useMemo(
    () => ({
      thinking,
      activityText,
      stopping,
      stopRequestInFlight,
      ...(stopping
        ? {
            afterStop: mobileStructuredSendQueues(queueCapable, state)
              ? ('queue' as const)
              : ('send' as const)
          }
        : {})
    }),
    [thinking, activityText, stopping, stopRequestInFlight, queueCapable, state]
  )
  const { items, currentRequests, actionablePromptIds, status } = state
  // The host's answer where it gives one: a prompt an agent that ended raised takes no answer.
  const [approvalPrompt, questionPrompt] = useMemo(() => {
    const prompts = { items, currentRequests, actionablePromptIds }
    return [
      actionableStructuredApproval(prompts, focusedPromptId),
      actionableStructuredQuestion(prompts, focusedPromptId)
    ] as const
  }, [items, currentRequests, actionablePromptIds, focusedPromptId])
  const taskPrompts = useMemo(
    () =>
      items.flatMap((item): NativeChatTaskPrompt[] =>
        (item.body.kind === 'approval' || item.body.kind === 'question') &&
        item.body.resolution.state === 'pending' &&
        item.agentId !== undefined &&
        isActionableStructuredAgentSessionPrompt(item.itemId, actionablePromptIds)
          ? [{ promptId: item.itemId, taskId: item.agentId }]
          : []
      ),
    [items, actionablePromptIds]
  )
  const usageLimitContinuation = useMobileUsageLimitContinuation({
    client,
    sessionId,
    sessionKey,
    agent,
    enabled:
      enabled && connected && hostSupport?.hostAccountSwitch === true && !options.peerSession,
    busy:
      isWorking ||
      stopping ||
      turnId !== null ||
      Boolean(state.nextQueuedMessageId) ||
      Boolean(queuedMessages?.length) ||
      sends.optimistic.length > 0 ||
      backgroundTasks.view.isMonitoring ||
      approvalPrompt !== null ||
      questionPrompt !== null,
    state,
    stateRef,
    commandPending: commandPendingRef,
    accept: sends.accept,
    refresh,
    onSendError,
    onActionResolved
  })
  // What a refused command's line on the phone stands on.
  const commandRefusalCauses = useMemo(
    () => ({
      working: turnId !== null,
      prompt: approvalPrompt !== null || questionPrompt !== null
    }),
    [approvalPrompt, questionPrompt, turnId]
  )
  const queued = useMobileStructuredQueuedMessageControls({
    agent: agent ?? undefined,
    sessionKey,
    agentName: agent ? (tuiAgentDisplayName(agent) ?? agent) : undefined,
    journalItems: state.items,
    queuedMessages,
    queuePause,
    submissions: state.submissions,
    agentWorking: isWorking,
    client,
    sessionId,
    editCapable: hostSupport ? hostSupport.queuedMessageEdit === true : null,
    ...(hostSupport ? { sendAllSupported: hostSupport.queueSendAll === true } : {}),
    canSendAll: approvalPrompt === null && questionPrompt === null && !isWorking,
    chatActive: enabled,
    enabled: enabled && connected,
    mutate,
    appendComposerText,
    onSendError,
    ...(onActionResolved ? { onActionResolved } : {})
  })
  // Stop never touches the queue: held cards stay on the host, visible on every
  // device, and resume only from the user's own next action.
  const requestCancel = useCallback(
    (prompt?: { itemId: string; expectedRevision: number }): Promise<boolean> =>
      requestMobileStructuredAgentSessionCancel({
        client,
        enabled,
        hostAnswersRepeatedStops,
        hostStopsConversation,
        inFlight: inFlightStopsRef.current,
        onSendError,
        prompt,
        promptCancelSupported,
        sessionId,
        stateRef
      }),
    [
      client,
      enabled,
      hostAnswersRepeatedStops,
      hostStopsConversation,
      onSendError,
      promptCancelSupported,
      sessionId,
      stateRef
    ]
  )

  const switchHarness = useCallback(
    (target: string, mode: MobileHarnessSwitchMode, hostName: string) =>
      requestMobileHarnessSwitch({
        client,
        sessionId,
        fence: stateRef.current.fence,
        agent: target,
        currentAgent: agent,
        hostName,
        mode
      }),
    [agent, client, sessionId, stateRef]
  )

  const visualSource = useMemo<MobileNativeChatVisualSource | null>(
    () => (client && sessionId ? { client, sessionId } : null),
    [client, sessionId]
  )
  const rewindUndoSource = useMemo(() => {
    const epoch = state.epoch
    return hostSupport?.rewindUndo && visualSource && epoch ? { ...visualSource, epoch } : undefined
  }, [hostSupport?.rewindUndo, state.epoch, visualSource])
  const readPositionSource = useMemo(() => {
    const epoch = state.epoch
    return hostSupport?.readPosition && visualSource && epoch
      ? { ...visualSource, epoch }
      : undefined
  }, [hostSupport?.readPosition, state.epoch, visualSource])

  return {
    ...options,
    consultActions,
    visualSource,
    ...(rewindUndoSource ? { rewindUndoSource } : {}),
    ...(readPositionSource ? { readPositionSource } : {}),
    ...(rewind.action ? { rewind: rewind.action } : {}),
    ...(interruptedContinue ? { interruptedContinue } : {}),
    switchHarness,
    messageAgent: activePick?.agent ?? null,
    pickMessageAgent,
    imagePreviewsByMessageId: sends.imagePreviewsByMessageId,
    session: {
      messages,
      status,
      transcriptLoading: status === 'loading',
      error: state.error,
      readFailedFinally: status === 'error' && isFinalAgentSessionReadRefusal(state.readRefusal),
      // History that can never be read from here ends paging; its line says so.
      hasMore: state.hasOlder && olderPages !== 'unavailable',
      loadingEarlier: olderPages === 'loading',
      olderPages,
      loadEarlier
    },
    isWorking,
    turnId,
    turnIndicator,
    ...(!isWorking &&
    !stopping &&
    !queuedMessages?.length &&
    sends.optimistic.length === 0 &&
    promptSuggestion
      ? { promptSuggestion }
      : {}),
    usageLimitContinuation,
    ...turnTiming,
    sendWithOutcome,
    cancel: () => void stopPress.track(() => requestCancel()),
    cancelPrompt: (prompt?: { itemId: string; expectedRevision: number }) =>
      requestCancel(prompt ?? pendingStructuredPromptIdentity(stateRef.current)),
    receipts: structuredQuestionTranscript(transcriptItems).receipts,
    actionablePromptIds: state.actionablePromptIds,
    taskPrompts,
    focusPrompt,
    permission: projectStructuredPermission(approvalPrompt),
    question: projectStructuredQuestion(questionPrompt, groupedDraft),
    respondPermission,
    respondQuestion,
    queued,
    commandRefusalCauses,
    backgroundTasks
  }
}
