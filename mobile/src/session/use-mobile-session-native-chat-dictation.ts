import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { useFocusEffect, useNavigation } from 'expo-router'
import { translate } from '../i18n/mobile-i18n'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useClipboardWriter } from '../platform/clipboard'
import { recordTerminalInputHistory } from '../terminal/terminal-input-history'
import { triggerError } from '../platform/haptics'
import { dictationAnnounceCopy } from '../dictation/mobile-dictation-announce-copy'
import {
  readChatComposerDictationTarget,
  type MobileNativeChatDictationPreview
} from '../dictation/mobile-dictation-composer-context'
import { useMobileDictationHost } from '../dictation/mobile-dictation-host-context'
import { useMobileDictationLeaveHold } from '../dictation/mobile-dictation-leave-hold'
import {
  dictationFailureMessage,
  isDictationSetupRequiredError
} from '../dictation/mobile-dictation-errors'
import { mobileDictationShownOnScreen } from '../dictation/mobile-dictation-shown'
import { insertDictationText } from '../dictation/mobile-dictation-text-insertion'
import { nativeChatDictationCopy } from '../dictation/mobile-session-native-chat-dictation-copy'
import {
  useDictationComputerName,
  useMobileDictationLive
} from '../dictation/use-mobile-dictation-live'
import { useMobileSessionDictationSetup } from '../dictation/use-mobile-session-dictation-setup'
import { routeDictationTranscript } from '../terminal/terminal-live-dictation-routing'
import { editMobileNativeChatDraft } from './mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from './mobile-native-chat-scope-key'
import {
  mobileSessionDictationDestination,
  type MobileDictationCapturedTarget
} from './mobile-session-dictation-destination'
import { notificationPaneTab } from './notification-pane-tab'
import { useMobileNativeChatController } from './use-mobile-native-chat-controller'
import { useMobileNativeChatChipOpeners } from './use-mobile-native-chat-chip-openers'
import { useMobileNativeChatInputLease } from './use-mobile-native-chat-input-lease'
import { useMobileNativeChatReadability } from './use-mobile-native-chat-readability'
import { useMobileNativeChatSendError } from './use-mobile-native-chat-send-error'
import { useMobileSendCompletionGeneration } from './use-mobile-send-completion-generation'
import type { MobileSessionFeedbackCapabilitiesModel } from './use-mobile-session-feedback-capabilities'
import { AGENT_SESSION_HOST_ACCOUNT_SWITCH_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-runtime-capabilities'

const SESSION_ROUTE_NAME = '[hostId]/session/[worktreeId]'

export function useMobileSessionNativeChatDictation(
  scope: MobileSessionFeedbackCapabilitiesModel,
  sendLiveTerminalInput: (handle: string, bytes: string) => Promise<boolean>
) {
  const {
    hostId,
    worktreeId,
    worktreeName,
    router,
    client,
    connState,
    agentSessionHostSupport,
    setInput,
    liveInputTerminalHandles,
    activeHandle,
    activeSessionTabId,
    sessionTabsRef,
    switchSessionTabRef,
    diffComments,
    diffCommentsRef,
    setShowDictationSetup,
    dictationMode,
    setDictationMode,
    setDictationEnabled,
    deviceTokenRef,
    dictationRouteContextRef,
    activeHandleRef,
    activeSessionTab,
    flushPendingLiveInputBeforeExternalSend,
    canSend,
    liveInputEnabled,
    showToast,
    resetLiveInputFocus
  } = scope
  const nativeChatScopeKey = mobileNativeChatScopeKey(hostId, worktreeId, activeSessionTabId)
  const nativeChatScopeKeyRef = useRef(nativeChatScopeKey)
  nativeChatScopeKeyRef.current = nativeChatScopeKey
  const nativeChatSendError = useMobileNativeChatSendError({
    scopeKey: nativeChatScopeKey,
    showToast
  })
  const nativeChatTranscriptIsLocalReadable = useMobileNativeChatReadability(client, worktreeId)
  const {
    ready: nativeChatInputLeaseReady,
    readyRef: nativeChatInputLeaseReadyRef,
    lockReason: nativeChatInputLockReason,
    markReady: markNativeChatInputLeaseReady,
    clear: clearNativeChatInputLease
  } = useMobileNativeChatInputLease({
    activeHandle,
    connected: connState === 'connected'
  })
  const hostAccountSwitch = scope.hostCapabilities.includes(
    AGENT_SESSION_HOST_ACCOUNT_SWITCH_RUNTIME_CAPABILITY
  )
  const openReviewRoute = useCallback((href: string) => router.push(href), [router])
  const nativeChatChipOpeners = useMobileNativeChatChipOpeners({
    hostId,
    worktreeId,
    client,
    openReview: openReviewRoute
  })
  const nativeChatController = useMobileNativeChatController({
    client,
    hostId,
    worktreeId,
    activeSessionTab,
    activeSessionTabId,
    activeHandleRef,
    deviceTokenRef,
    nativeChatTranscriptIsLocalReadable,
    nativeChatInputLeaseReady,
    connState,
    agentSessionHostSupport: agentSessionHostSupport
      ? { ...agentSessionHostSupport, hostAccountSwitch }
      : null,
    onSendError: nativeChatSendError.show,
    onSendResolved: nativeChatSendError.clear,
    nativeChatChipOpeners: nativeChatChipOpeners.openers
  })
  const { toggleTabChatView, showNativeChat, showNativeChatRef } = nativeChatController
  nativeChatSendError.bannerMountedRef.current = showNativeChat
  nativeChatSendError.keepWhile(nativeChatController.nativeChatCommandRefusalCauses)
  const nativeChatOverlayInputLockReason =
    activeSessionTab?.type === 'agent-session'
      ? connState === 'connected'
        ? null
        : 'disconnected'
      : nativeChatInputLockReason
  const routeKey = nativeChatScopeKey ?? `${hostId}\0${worktreeId}`
  const getSendCompletionGeneration = useMobileSendCompletionGeneration({
    onBlur: resetLiveInputFocus,
    surfaceKey: JSON.stringify([routeKey, activeHandle, showNativeChat, liveInputEnabled])
  })

  const executionHost = useWorkspaceExecutionHost()
  const host = useMobileDictationHost()
  const { attach, refresh, start: startHost } = host
  const computerName = useDictationComputerName(hostId)
  const clipboard = useClipboardWriter()
  const navigation = useNavigation()
  const navigationRef = useRef(navigation)
  navigationRef.current = navigation

  const sessionKey = JSON.stringify([hostId, executionHost ?? null, worktreeId])
  const [instance] = useState(() => ({}))
  const [inFront, setInFront] = useState(true)
  useFocusEffect(
    useCallback(() => {
      setInFront(true)
      return () => setInFront(false)
    }, [])
  )
  const shown = mobileDictationShownOnScreen({
    ownedHere: host.owner?.sessionKey === sessionKey,
    inFront
  })
  // Only the screen showing the dictation re-renders on its every word; the rest see one idle object.
  const dictation = useSyncExternalStore(
    host.subscribe,
    shown ? host.getDictation : host.getIdleDictation
  )
  const busyElsewhere = useSyncExternalStore(host.subscribe, host.getUnderway) && !shown

  const [capturedTarget, setCapturedTarget] = useState<MobileDictationCapturedTarget | null>(null)
  const capturedTargetRef = useRef<MobileDictationCapturedTarget | null>(null)

  const reportDictationFailure = useCallback(
    (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      if (isDictationSetupRequiredError(message)) {
        setShowDictationSetup(true)
        return
      }
      triggerError()
      showToast(dictationFailureMessage(message, translate))
    },
    [setShowDictationSetup, showToast]
  )

  const tell = useCallback(
    (message: string, spoken = message) => {
      showToast(message)
      host.announce(spoken)
    },
    [host, showToast]
  )

  const keepUndeliveredDictation = useCallback(
    (text: string) => {
      triggerError()
      void clipboard.writeText(text).then(
        () => tell(nativeChatDictationCopy.insertFailedCopied()),
        () => tell(nativeChatDictationCopy.insertFailed())
      )
    },
    [clipboard, tell]
  )

  const insertInPlace = useCallback(
    (text: string): boolean => {
      const target = capturedTargetRef.current
      if (target?.field === 'chat' || (target === null && showNativeChatRef.current)) {
        const scopeKey = target?.field === 'chat' ? target.scope : nativeChatScopeKeyRef.current
        const anchor = target?.field === 'chat' ? target.anchor : null
        let caret = 0
        const apply = (current: string) => {
          const next = insertDictationText(current, text, anchor)
          caret = next.caret
          return next.text
        }
        if (scopeKey && scopeKey !== nativeChatScopeKeyRef.current) {
          editMobileNativeChatDraft(scopeKey, apply)
        } else {
          nativeChatController.setChatComposerText(apply)
          readChatComposerDictationTarget(scopeKey)?.placeCaret(caret)
        }
        tell(nativeChatDictationCopy.inserted(), dictationAnnounceCopy.inserted())
        return true
      }

      const routeContext = dictationRouteContextRef.current
      dictationRouteContextRef.current = null
      const route = routeDictationTranscript(
        text,
        target ? target.field === 'live' : (routeContext?.liveInputEnabled ?? liveInputEnabled)
      )
      if (route.kind === 'live-insert') {
        const insertHandle =
          target?.field === 'live'
            ? target.handle
            : (routeContext?.handle ?? activeHandleRef.current)
        if (!insertHandle) {
          keepUndeliveredDictation(text)
          return true
        }
        void (async () => {
          const flushedPendingInput = await flushPendingLiveInputBeforeExternalSend(insertHandle)
          if (!flushedPendingInput) {
            keepUndeliveredDictation(text)
            return
          }
          const sent = await sendLiveTerminalInput(insertHandle, route.text)
          if (sent) {
            recordTerminalInputHistory(route.text, 'dictation')
            tell(nativeChatDictationCopy.inserted(), dictationAnnounceCopy.inserted())
          } else {
            keepUndeliveredDictation(text)
          }
        })()
        return true
      }
      // The retained draft setter edits the focused handle, not the one that heard the dictation.
      const draftHandle = activeHandleRef.current
      if (!draftHandle || (target?.field === 'buffered' && target.handle !== draftHandle)) {
        keepUndeliveredDictation(text)
        return true
      }
      setInput((current) => insertDictationText(current, route.text, null).text)
      tell(nativeChatDictationCopy.inserted(), dictationAnnounceCopy.inserted())
      return true
    },
    [
      activeHandleRef,
      dictationRouteContextRef,
      flushPendingLiveInputBeforeExternalSend,
      keepUndeliveredDictation,
      liveInputEnabled,
      nativeChatController,
      sendLiveTerminalInput,
      setInput,
      showNativeChatRef,
      tell
    ]
  )

  const screenRef = useRef({
    shown,
    insert: insertInPlace,
    reportFailure: reportDictationFailure,
    showToast
  })
  useLayoutEffect(() => {
    screenRef.current = {
      shown,
      insert: insertInPlace,
      reportFailure: reportDictationFailure,
      showToast
    }
  })

  useEffect(
    () =>
      attach({
        instance,
        sessionKey,
        shown: () => screenRef.current.shown,
        insert: (text) => screenRef.current.insert(text),
        reportFailure: (err) => {
          dictationRouteContextRef.current = null
          screenRef.current.reportFailure(err)
        },
        toast: (message) => screenRef.current.showToast(message),
        bringToFront: (targetPaneKey) => {
          if (targetPaneKey) {
            const tab = notificationPaneTab(sessionTabsRef.current, targetPaneKey)
            if (tab) {
              switchSessionTabRef.current?.(tab)
            }
          }
          const current = navigationRef.current
          current?.dispatch({
            type: 'POP_TO',
            payload: {
              name: SESSION_ROUTE_NAME,
              params: targetPaneKey ? { paneKey: targetPaneKey } : undefined,
              merge: true
            },
            target: current.getState()?.key
          })
        }
      }),
    [attach, dictationRouteContextRef, instance, sessionKey, sessionTabsRef, switchSessionTabRef]
  )
  // The pill reads shown() on the host's render.
  useEffect(() => refresh(), [refresh, shown])

  const {
    phoneDictation,
    removeFillerWords,
    dictationTerms,
    silenceSeconds,
    dictationNeedsSetupRef,
    closeDictationSetup,
    refreshDictationMode
  } = useMobileSessionDictationSetup({
    client,
    connState,
    worktreeId,
    setShowDictationSetup,
    setDictationMode,
    setDictationEnabled
  })

  // Starting needs the host (unless the phone hears chat itself); a reconnect never ends a live recording.
  const dictationCanStart = showNativeChat
    ? connState === 'connected' || phoneDictation.ready
    : canSend

  const startDictation = useCallback(() => {
    if (busyElsewhere) {
      triggerError()
      return
    }
    if (!dictationCanStart) {
      return
    }
    if (dictationNeedsSetupRef.current && !phoneDictation.readyRef.current) {
      setShowDictationSetup(true)
      return
    }
    const isLiveTerminal = activeHandle !== null && liveInputTerminalHandles.has(activeHandle)
    const routeContext = activeHandle
      ? { handle: activeHandle, liveInputEnabled: isLiveTerminal }
      : null
    dictationRouteContextRef.current = routeContext

    const nextTarget: MobileDictationCapturedTarget = showNativeChat
      ? {
          field: 'chat',
          scope: nativeChatScopeKey,
          anchor: readChatComposerDictationTarget(nativeChatScopeKey)?.readAnchor() ?? null
        }
      : isLiveTerminal && activeHandle
        ? { field: 'live', handle: activeHandle }
        : { field: 'buffered', handle: activeHandle }
    capturedTargetRef.current = nextTarget
    setCapturedTarget(nextTarget)

    const destination = mobileSessionDictationDestination(nextTarget, {
      hostId,
      worktreeId,
      worktreeName,
      executionHost,
      activeSessionTab,
      client
    })

    void startHost({
      instance,
      sessionKey,
      client,
      hostId,
      ...destination,
      dictationMode,
      silenceSeconds,
      removeFillerWords,
      dictationTerms,
      worktreeId,
      computerName,
      writeClipboard: clipboard.writeText
    })
  }, [
    activeHandle,
    activeSessionTab,
    busyElsewhere,
    client,
    clipboard.writeText,
    computerName,
    dictationCanStart,
    dictationMode,
    dictationNeedsSetupRef,
    dictationRouteContextRef,
    dictationTerms,
    executionHost,
    hostId,
    instance,
    liveInputTerminalHandles,
    nativeChatScopeKey,
    phoneDictation.readyRef,
    removeFillerWords,
    sessionKey,
    setShowDictationSetup,
    showNativeChat,
    silenceSeconds,
    startHost,
    worktreeId,
    worktreeName
  ])

  const cancelDictation = useCallback(() => {
    dictationRouteContextRef.current = null
    void dictation.cancel()
  }, [dictation, dictationRouteContextRef])

  const handleDictationToggle = useCallback(() => {
    if (dictation.failure) {
      void dictation.retry()
    } else if (dictation.isProcessing) {
      // Ignore toggles until finish settles; a tap must not discard what was said.
    } else if (dictation.isStarting || dictation.isRecording) {
      host.stop()
    } else {
      startDictation()
    }
  }, [dictation, host, startDictation])

  // Hold mode: press starts, release stops — like a walkie-talkie.
  const handleDictationPressIn = useCallback(() => {
    if (!dictation.isStarting && !dictation.isRecording && !dictation.isProcessing) {
      startDictation()
    }
  }, [dictation, startDictation])

  const handleDictationPressOut = useCallback(() => {
    // Speech is held from the press, so a release while starting finishes once the host answers.
    if (dictation.isStarting || dictation.isRecording) {
      host.stop()
    }
  }, [dictation, host])

  const leaveKeepsPage = useCallback(() => router.canGoBack(), [router])
  const dictationLeaveHold = useMobileDictationLeaveHold(dictation, leaveKeepsPage)
  const dictationLive = useMobileDictationLive(dictation, cancelDictation, hostId)

  const heard = dictation.transcriptSoFar
  const chatDictationPreview = useMemo<MobileNativeChatDictationPreview | null>(
    () =>
      heard && capturedTarget?.field === 'chat'
        ? { scope: capturedTarget.scope, anchor: capturedTarget.anchor, text: heard }
        : null,
    [capturedTarget, heard]
  )
  const liveDictationText =
    capturedTarget?.field === 'live' && capturedTarget.handle === activeHandle ? heard : ''
  const bufferedDictationText =
    capturedTarget?.field === 'buffered' &&
    (capturedTarget.handle === null || capturedTarget.handle === activeHandle)
      ? heard
      : ''

  useEffect(() => {
    diffCommentsRef.current = diffComments
  }, [diffComments])

  return {
    nativeChatScopeKey,
    nativeChatSendError,
    nativeChatTranscriptIsLocalReadable,
    nativeChatInputLeaseReady,
    nativeChatInputLeaseReadyRef,
    nativeChatInputLockReason,
    nativeChatOverlayInputLockReason,
    markNativeChatInputLeaseReady,
    clearNativeChatInputLease,
    nativeChatController,
    nativeChatChipDetail: nativeChatChipOpeners.detail,
    closeNativeChatChipDetail: nativeChatChipOpeners.closeDetail,
    nativeChatChipScopeKey: nativeChatChipOpeners.scopeKey,
    getSendCompletionGeneration,
    toggleTabChatView,
    showNativeChat,
    showNativeChatRef,
    dictation,
    dictationLive,
    dictationLeaveHold,
    chatDictationPreview,
    liveDictationText,
    bufferedDictationText,
    startDictation,
    cancelDictation,
    handleDictationToggle,
    handleDictationPressIn,
    handleDictationPressOut,
    closeDictationSetup,
    refreshDictationMode
  }
}

export type MobileSessionNativeChatDictationModel = MobileSessionFeedbackCapabilitiesModel &
  ReturnType<typeof useMobileSessionNativeChatDictation>
