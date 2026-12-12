import { recordTerminalInputHistory } from '../terminal/terminal-input-history'
import { lazy, Suspense, useCallback, useContext, useMemo } from 'react'
import { nativeChatTaskListPredecessors } from '../../../src/shared/native-chat-task-list-history'
import {
  MobileNativeChatDisclosureContext,
  useMobileNativeChatDisclosures
} from './mobile-native-chat-disclosure-store'
import { MobileNativeChatRunEnvContext } from './mobile-native-chat-run-env'
import {
  DEFAULT_NATIVE_CHAT_WORK_DETAIL,
  type NativeChatWorkDetail
} from '../../../src/shared/native-chat-appearance-settings'
import {
  ActivityIndicator,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Text,
  View
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import type { AskAnswerSelection, AskPrompt } from '../../../src/shared/native-chat-ask'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type {
  NativeChatLiveTurnIndicator,
  NativeChatSettledTurns
} from '../../../src/shared/native-chat-turn-status'
import type { NativeChatTurnJournal } from '../../../src/shared/native-chat-turn-membership'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import type {
  NativeChatTaskPrompt,
  NativeChatTaskReport
} from '../../../src/shared/native-chat-task-roster'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { styles } from './mobile-native-chat-view-styles'
import { mobileNativeChatListFooter } from './mobile-native-chat-list-footer'
import { mobileNativeChatListHeader } from './mobile-native-chat-list-header'
import {
  buildMobileNativeChatTransientData,
  mobileNativeChatEmptyState,
  type MobileNativeChatPendingItem
} from './mobile-native-chat-render-data'
import { MobileNativeChatItemSourceContext } from './mobile-native-chat-item-read'
import { withMobileBrainstormRows } from './brainstorm/mobile-brainstorm-model'
import { useMobileBrainstorm } from './brainstorm/use-mobile-brainstorm'
import { useMobileNativeChatRowKeys } from './mobile-native-chat-row-keys'
import { useMobileNativeChatPinchGesture } from './use-mobile-native-chat-pinch-gesture'
import { useMobileNativeChatTailFollow } from './use-mobile-native-chat-tail-follow'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'
import { mobileNativeChatRowStateWithUnread } from './mobile-native-chat-page-heights'
import {
  mobileNativeChatComposerPlaceholder,
  useSettledMobileNativeChatInputLock
} from './use-mobile-native-chat-input-lease'
import { MobileNativeChatLiveLine } from './MobileNativeChatLiveLine'
import { MobileNativeChatTurnStatus } from './MobileNativeChatTurnStatus'
import { MobileNativeChatFloatingControls } from './MobileNativeChatFloatingControls'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import {
  MobileNativeChatComposer,
  type MobileNativeChatStructuredComposer
} from './MobileNativeChatComposer'
import { MobileNativeChatPromptCard } from './MobileNativeChatPromptCard'
import { NO_COMPOSER_TRAY, type ComposerTrayProps } from './use-mobile-native-chat-composer-tray'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import type { MobileChatQuestion } from './mobile-native-chat-question'
import type { MobileNativeChatSessionOptionPickersProps } from './MobileNativeChatSessionOptionPickers'
import { MobileNativeChatScrollHold } from './MobileNativeChatScrollHold'
import { MobileNativeChatRowList } from './MobileNativeChatRowList'
import { useMobileNativeChatRowRenderer } from './use-mobile-native-chat-row-renderer'
import {
  useMobileNativeChatReadPosition,
  type MobileNativeChatReadPositionSource
} from './use-mobile-native-chat-read-position'
import { selectMobileSkillUses } from './mobile-native-chat-skill-use'
import { selectMobileFoldedTestResults } from './mobile-native-chat-test-result-rows'
import { selectMobileMentions } from './mobile-native-chat-mentions'
import { liveMobileDebateRound, selectMobileConsultRows } from './mobile-native-chat-consult-items'
import { MobileNativeChatConsultContext } from './mobile-native-chat-consult-context'
import type { MobilePeerSession } from './mobile-native-chat-peer-session'
import { MobileNativeChatDebateControls } from './MobileNativeChatDebateControls'
import { MobileNativeChatPeerSessionBanner } from './MobileNativeChatPeerSessionBanner'
import type { MobileNativeChatStatus } from './use-mobile-native-chat-session'
import type { OlderPagePhase } from './use-mobile-older-page-loader'
import type { MobileChatFollowUpIntent } from './mobile-native-chat-follow-up-preference'
import type { ClipboardReader } from '../platform/clipboard'

// Lazy (SessionDockColumn's pattern): the header renders only while a brainstorm is live, and
// a static import would pull its markdown full-size sheet and that sheet's native clipboard
// copy button into every chat's load graph.
const MobileBrainstormHeader = lazy(async () => ({
  default: (await import('./brainstorm/MobileBrainstormHeader')).MobileBrainstormHeader
}))

export type MobileNativeChatInputLockReason = 'disconnected' | 'waiting' | 'unavailable'

type Props = ComposerTrayProps & {
  /** Raw transcript, only for telling "still loading" from "loaded and empty". */
  messages: NativeChatMessage[]
  /** `messages` with noise stripped and tool turns folded in, from the overlay. */
  folded: NativeChatMessage[]
  status: MobileNativeChatStatus
  error?: string
  /** The read failed for good (damage, a newer Quirky's chat): its error takes the whole pane. */
  readFailedFinally?: boolean
  /** Resolved agent for this chat; names the empty-state copy (desktop parity). */
  agent?: string | null
  agentWorking?: boolean
  canStop?: boolean
  /** Structured lane: per-turn "Working for N" status plus live tool progress,
   *  replacing the bridge lane's static three-dot working row (desktop parity). */
  structuredActivityUi?: boolean
  /** What labels the live turn's one indicator row (structured lane only). */
  turnIndicator?: NativeChatLiveTurnIndicator | null
  /** Structured lane: host-recorded turn timing feeding the per-turn status rows. */
  workingStartedAt?: number | null
  settledTurns?: NativeChatSettledTurns | null
  /** Structured lane: the journal that places each row in its turn. */
  turnJournal?: NativeChatTurnJournal | null
  receipts?: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  /** Structured lane: the background tasks the host holds now, for the task cards. */
  taskLive?: readonly NativeChatTaskReport[]
  /** Structured lane: open prompts a subagent asked, by that subagent. */
  taskPrompts?: readonly NativeChatTaskPrompt[]
  actionablePromptIds?: readonly string[]
  /** Interrupt a provider turn (Stop takes the composer's Send slot). */
  onStop?: () => void
  /** Live partial assistant text to show as an in-progress bubble, already gated
   *  by the overlay against the transcript catching up. */
  streaming: string | null
  hasMore?: boolean
  olderPages?: OlderPagePhase
  /** `settled`: on the page, an older page waits for it so it never lands under a moving reader. */
  onLoadEarlier?: (settled?: () => Promise<void>) => void
  onSend: (text: string, intent?: MobileChatFollowUpIntent) => Promise<boolean>
  followUpChoices?: boolean
  /** Route identity used to fence accepted sends that settle after a tab/view switch. */
  sendSurfaceId: string
  /** Reads the retained route's focus generation for accepted-send fencing. */
  getSendCompletionGeneration: () => number
  /** Reads user draft mutations from the route-owned controller. */
  getComposerEditGeneration: () => number
  /** Accepted user echoes awaiting transcript replacement, including image previews. */
  pending: MobileNativeChatPendingItem[]
  /** Local photo URIs retained when the authoritative transcript replaces an
   *  optimistic image bubble. */
  imagePreviewsByMessageId?: Record<string, string[]>
  /** Controlled composer text (owned by the route so dictation can write to it). */
  composerText: string
  onComposerTextChange: (text: string) => void
  onAttachImage?: () => void
  onPasteImage?: () => void
  clipboard?: ClipboardReader
  /** Pending image attachments shown as composer thumbnails until the next send. */
  attachments?: PendingNativeChatImage[]
  onRemoveAttachment?: (id: string) => void
  isAttaching?: boolean
  onMicPress?: () => void
  micActive?: boolean
  micStarting?: boolean
  micProcessing?: boolean
  dictationMode?: string
  onMicPressIn?: () => void
  onMicPressOut?: () => void
  inputLockReason?: MobileNativeChatInputLockReason | null
  queueOffline?: boolean
  /** Route-reported send failure (answer cards, permission replies, stop). Shares the
   *  inline banner with a rejected composer send, so one failure paints once. The
   *  route routes these here only while this view is mounted, and falls back to its
   *  toast otherwise — a deferred failure must not land on an unmounted banner. */
  sendErrorMessage?: string | null
  /** Clears `sendErrorMessage` once a later send is accepted. */
  onClearSendError?: () => void
  filePaths?: string[]
  onNeedFiles?: (query: string) => void
  /** Model/session-option pickers for the composer action row (desktop parity). */
  sessionOptions?: MobileNativeChatSessionOptionPickersProps | null
  /** A structured chat's + sheet, files and skills; absent on a terminal-backed chat. */
  structuredComposer?: MobileNativeChatStructuredComposer | null
  /** A pending agent question/permission detected from live status, shown as a
   *  native card above the composer; answering sends text to the agent. */
  /** Structured AskUserQuestion prompt parsed from the transcript (preferred over
   *  the heuristic question card). */
  ask?: AskPrompt | null
  /** Stable key for the ask card. Dismissal state lives in the controller (it
   *  must survive this subtree unmounting on a chat↔terminal toggle). */
  askKey?: string | null
  /** Hide the answered/dismissed ask until a different question arrives. */
  onDismissAsk?: () => void
  /** Deliver the ask answer as per-question selections; the send hook turns them
   *  into selector keystrokes (Claude) or pasted label text (other agents). */
  onAnswerAsk?: (prompt: AskPrompt, selections: AskAnswerSelection[]) => Promise<boolean>
  onCancelAsk?: () => Promise<boolean>
  /** Cancel a structured approval/question with exact item identity when supported. */
  onCancelPrompt?: (prompt?: { itemId: string; expectedRevision: number }) => Promise<boolean>
  onCollapseAsk?: () => void
  onCollapsePrompt?: () => void
  collapsedPrompt?: { title: string; expand: () => void } | null
  question?: MobileChatQuestion | null
  onAnswerQuestion?: (text: string) => Promise<boolean>
  permission?: MobileChatPermission | null
  promptKey?: string | null
  onRespondPermission?: (send: string) => Promise<boolean>
  /** Open a worktree file tapped in agent markdown. */
  onOpenFile?: (relativePath: string) => void
  /** Set when this chat serves another as its peer: a read-only banner stands where the composer
   *  goes. Undefined until the host says, null for an ordinary chat. */
  peerSession?: MobilePeerSession | null
  /** Pixels to lift the composer by when the soft keyboard is open. The route
   *  owns keyboard tracking (the app uses manual lift, not KeyboardAvoidingView). */
  keyboardInset?: number
  /** Hides the thread, kept mounted, while the composer stays: the avatar's card stands alone. */
  transcriptHidden?: boolean
  /** How settled work runs open by default, from the serving host; absent reads as Compact. */
  workDetail?: NativeChatWorkDetail
  /** Phone clock minus host clock, for a live run's elapsed time; absent omits it. */
  hostClockOffsetMs?: number
  /** The chat whose host keeps the owner's last seen reply; absent on an older host. */
  readPositionSource?: MobileNativeChatReadPositionSource | null
}

export function MobileNativeChatView({
  messages,
  folded,
  status,
  error,
  readFailedFinally = false,
  agent,
  agentWorking,
  canStop = agentWorking,
  structuredActivityUi = false,
  turnIndicator = null,
  workingStartedAt,
  settledTurns,
  turnJournal = null,
  receipts = null,
  taskLive,
  taskPrompts,
  actionablePromptIds,
  onStop,
  streaming,
  hasMore,
  olderPages = 'idle',
  onLoadEarlier,
  onSend,
  followUpChoices,
  sendSurfaceId,
  getSendCompletionGeneration,
  getComposerEditGeneration,
  pending,
  imagePreviewsByMessageId,
  composerText,
  onComposerTextChange,
  onAttachImage,
  onPasteImage,
  clipboard,
  attachments,
  onRemoveAttachment,
  isAttaching,
  onMicPress,
  micActive,
  micStarting,
  micProcessing,
  dictationMode,
  onMicPressIn,
  onMicPressOut,
  inputLockReason,
  queueOffline = false,
  sendErrorMessage,
  onClearSendError,
  filePaths,
  onNeedFiles,
  sessionOptions,
  structuredComposer = null,
  ask,
  askKey,
  onDismissAsk,
  onAnswerAsk,
  onCancelAsk,
  onCancelPrompt,
  onCollapseAsk,
  onCollapsePrompt,
  collapsedPrompt,
  question,
  onAnswerQuestion,
  permission,
  promptKey,
  onRespondPermission,
  composerTray: { content: trayContent, composerInputRef: inputRef } = NO_COMPOSER_TRAY,
  peerSession = null,
  onOpenFile,
  keyboardInset = 0,
  transcriptHidden = false,
  workDetail,
  hostClockOffsetMs,
  readPositionSource = null
}: Props): React.JSX.Element {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  // Lift the composer clear of the keyboard, plus the bottom safe-area so it
  // never sits under the home indicator / nav bar (mirrors the terminal dock).
  const bottomPad = keyboardInset > 0 ? keyboardInset + insets.bottom : insets.bottom
  const { fontScale, pinchGesture } = useMobileNativeChatPinchGesture()

  // `data` is the list source: folded transcript + synthetic streaming bubble +
  // route-owned accepted echoes. Memoize on the same deps so the
  // downstream autoscroll effects/`renderItem` keep referential stability.
  const brainstorm = useMobileBrainstorm({
    items: turnJournal?.items,
    source: useContext(MobileNativeChatItemSourceContext)
  })
  const foldedWithBrainstorm = useMemo(
    () => withMobileBrainstormRows(folded, turnJournal?.items, brainstorm.snapshot),
    [folded, turnJournal, brainstorm.snapshot]
  )
  const { data } = useMemo(
    () =>
      buildMobileNativeChatTransientData({
        messages,
        folded: foldedWithBrainstorm,
        streaming,
        pending,
        imagePreviewsByMessageId
      }),
    [messages, foldedWithBrainstorm, streaming, pending, imagePreviewsByMessageId]
  )
  const tail = useMobileNativeChatTailFollow({ hasItems: data.length > 0, scopeKey: sendSurfaceId })
  const { jumpToTail, recordScrollMetrics, scrollMayLoadEarlier, pageSettled } = tail

  const handleSend = useCallback(
    async (text: string, intent?: MobileChatFollowUpIntent): Promise<boolean> => {
      const historyText = text.trim()
      const accepted = intent ? await onSend(text, intent) : await onSend(text)
      if (accepted && historyText) {
        recordTerminalInputHistory(historyText, 'chat')
      }
      if (!accepted) {
        return false
      }
      // The route-owned banner outlives this send; a success must retire it too,
      // or a stale "Message not sent" sits above the delivered message.
      onClearSendError?.()
      // Always jump to the newest message when the user sends.
      jumpToTail()
      return true
    },
    [onSend, onClearSendError, jumpToTail]
  )

  const loadEarlier = useCallback(() => onLoadEarlier?.(pageSettled), [onLoadEarlier, pageSettled])

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset } = e.nativeEvent
      recordScrollMetrics(e.nativeEvent)
      // Near the top — page in older history. Only the reader's drag: a pin reports offsets too.
      // After a failure only a tap retries, so a reader still at the top can't loop the spinner.
      if (contentOffset.y < 60 && hasMore && olderPages === 'idle' && scrollMayLoadEarlier()) {
        loadEarlier()
      }
    },
    [hasMore, olderPages, loadEarlier, scrollMayLoadEarlier, recordScrollMetrics]
  )

  // Per-turn status rows: one live indicator while the turn runs, then a settled
  // "Worked for N" row. The structured lane owns them; the bridge lane gets the live line only.
  const promptPending = ask != null || permission != null || question != null
  const skillUses = useMemo(() => selectMobileSkillUses(turnJournal?.items), [turnJournal?.items])
  const skillUseIds = useMemo(() => new Set(skillUses.keys()), [skillUses])
  const foldedTestResults = useMemo(
    () => selectMobileFoldedTestResults(turnJournal?.items),
    [turnJournal?.items]
  )
  const turns = useMobileNativeChatTurnDisclosure({
    messages: data,
    enabled: structuredActivityUi,
    isWorking: agentWorking === true,
    workingStartedAt,
    settledTurns,
    turnJournal,
    thinking: turnIndicator?.thinking === true,
    activityText: turnIndicator?.activityText ?? null,
    // The display status, decided once in the session hook.
    stopping: turnIndicator?.stopping === true,
    lineYields: promptPending,
    promptPending,
    receipts,
    skillUseIds,
    foldedTestResults,
    taskLive,
    taskPrompts,
    scopeKey: sendSurfaceId
  })

  // What the reader opened in this chat's runs, kept above the rows the list recycles or windows out.
  const rowKeys = useMobileNativeChatRowKeys(
    foldedWithBrainstorm,
    messages,
    sendSurfaceId,
    turns.presentation
  )
  const disclosures = useMobileNativeChatDisclosures(sendSurfaceId)
  const read = useMobileNativeChatReadPosition({
    source: readPositionSource,
    messages,
    rows: turns.listMessages,
    rowKeyOf: rowKeys.keyOf,
    hasMore: hasMore === true,
    hidden: transcriptHidden,
    listRef: tail.placeHold.listRef
  })
  const readScroll = read.onScroll
  const onListScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      onScroll(event)
      readScroll(event.nativeEvent)
    },
    [onScroll, readScroll]
  )
  const taskListPredecessors = useMemo(() => nativeChatTaskListPredecessors(data), [data])
  const mentions = useMemo(() => selectMobileMentions(turnJournal?.items), [turnJournal?.items])
  const consultRows = useMemo(
    () => selectMobileConsultRows(turnJournal?.items),
    [turnJournal?.items]
  )
  const consult = useContext(MobileNativeChatConsultContext)
  const liveDebate = consult && !peerSession ? liveMobileDebateRound(consultRows) : null
  const renderItem = useMobileNativeChatRowRenderer({
    rowKeyOf: rowKeys.keyOf,
    runOwners: rowKeys.runOwners,
    taskListPredecessors,
    fontScale,
    onOpenFile,
    structuredActivityUi,
    turns,
    turnJournal,
    agent,
    receipts,
    actionablePromptIds,
    brainstorm,
    skillUses,
    mentions,
    consultRows,
    unreadItemId: read.unreadItemId
  })
  const rowState = useMemo(
    () => mobileNativeChatRowStateWithUnread(turns.resolveRow, read.unreadItemId),
    [turns.resolveRow, read.unreadItemId]
  )

  const liveStatus =
    turns.liveLine || turns.liveFooter ? (
      <>
        {turns.liveLine ? (
          <MobileNativeChatLiveLine
            line={turns.liveLine}
            onToggleReasoning={turns.onToggleReasoning}
            fontScale={fontScale}
            onOpenFile={onOpenFile}
          />
        ) : null}
        {turns.liveFooter ? (
          <MobileNativeChatTurnStatus
            startedAt={turns.liveFooter.status.startedAt}
            ending={turns.liveFooter.ending}
          />
        ) : null}
      </>
    ) : null

  const header = mobileNativeChatListHeader(hasMore, olderPages, loadEarlier)
  // How rows draw: a change re-lays every row, which the place-hold and the window both follow.
  const layoutKey = `${fontScale}:${workDetail ?? 'compact'}`
  const runEnv = useMemo(
    () => ({
      workDetail: workDetail ?? DEFAULT_NATIVE_CHAT_WORK_DETAIL,
      ...(hostClockOffsetMs === undefined ? {} : { hostClockOffsetMs })
    }),
    [hostClockOffsetMs, workDetail]
  )
  const pageHeader = (measuring: boolean) =>
    mobileNativeChatListHeader(hasMore, olderPages, loadEarlier, measuring)
  const footer = mobileNativeChatListFooter(liveStatus, turns.waitingRows, renderItem)
  const emptyState = mobileNativeChatEmptyState(status, agent ?? null, error)

  const lockReason = useSettledMobileNativeChatInputLock(inputLockReason)
  // Why only Send, terminal-backed only: that send types into the agent's prompt and can answer it,
  // while drafting never does; the host queues a structured send behind it.
  const expandedPromptOwnsSend =
    !structuredActivityUi && !collapsedPrompt && (ask ?? permission ?? question) != null
  const emptyStateView = emptyState ? (
    <View style={styles.center}>
      <Text style={styles.emptyTitle}>{emptyState.title}</Text>
      <Text style={styles.emptySubtitle}>{emptyState.subtitle}</Text>
    </View>
  ) : null

  // Whatever was already on screen: nothing here can act on a chat that cannot load, and its words
  // say why once, as a fresh open's do.
  if (readFailedFinally && emptyStateView) {
    return <View style={[styles.root, { paddingBottom: bottomPad }]}>{emptyStateView}</View>
  }

  return (
    <View style={[styles.root, { paddingBottom: bottomPad }]}>
      {brainstorm.snapshot.state ? (
        <Suspense fallback={null}>
          <MobileBrainstormHeader state={brainstorm.snapshot.state} actions={brainstorm.actions} />
        </Suspense>
      ) : null}
      {transcriptHidden ? <View style={styles.listWrap} /> : null}
      {status === 'loading' && messages.length === 0 ? (
        <View style={[styles.center, transcriptHidden && styles.hidden]}>
          <ActivityIndicator color={colors.textSecondary} />
        </View>
      ) : (
        <GestureHandlerRootView style={[styles.listWrap, transcriptHidden && styles.hidden]}>
          <MobileNativeChatDisclosureContext.Provider value={disclosures}>
            <MobileNativeChatRunEnvContext.Provider value={runEnv}>
              <MobileNativeChatScrollHold
                {...{ rowKeys, layoutKey, ...tail.placeHold }}
                roots={disclosures.roots}
                runPlacements={rowKeys.runPlacements}
              >
                <GestureDetector gesture={pinchGesture}>
                  <MobileNativeChatRowList
                    {...{ tail, rowKeys, renderItem, footer, emptyStateView, layoutKey }}
                    onScroll={onListScroll}
                    onViewableItemsChanged={read.onViewableItemsChanged}
                    rows={turns.listMessages}
                    roots={disclosures.roots}
                    rowState={rowState}
                    contentContainerStyle={styles.listContent}
                    header={pageHeader}
                    nativeHeader={header}
                    hasHeader={hasMore === true}
                  />
                </GestureDetector>
              </MobileNativeChatScrollHold>
            </MobileNativeChatRunEnvContext.Provider>
          </MobileNativeChatDisclosureContext.Provider>
          <MobileNativeChatFloatingControls
            showJumpToTail={tail.showJumpToTail}
            onJumpToTail={jumpToTail}
          />
        </GestureHandlerRootView>
      )}
      <MobileNativeChatPromptCard
        key={promptKey ?? undefined}
        {...{
          ask,
          askKey,
          onDismissAsk,
          onAnswerAsk,
          onCancelAsk,
          onCancelPrompt,
          onCollapseAsk
        }}
        {...{ permission, onRespondPermission, question, onAnswerQuestion, onCollapsePrompt }}
        collapsedPrompt={collapsedPrompt}
      />
      {sendErrorMessage ? (
        // This banner is the only channel for a send failure — announce it.
        <View
          style={styles.sendError}
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
        >
          <Text style={styles.sendErrorText}>{sendErrorMessage}</Text>
        </View>
      ) : null}
      {liveDebate ? <MobileNativeChatDebateControls round={liveDebate} /> : null}
      {/* Directly on the composer, which it tucks into. */}
      {trayContent}
      {peerSession ? (
        <MobileNativeChatPeerSessionBanner peer={peerSession} />
      ) : (
        <MobileNativeChatComposer
          structured={structuredActivityUi ? structuredComposer : null}
          value={composerText}
          onChangeText={onComposerTextChange}
          onSend={handleSend}
          {...(followUpChoices === undefined ? {} : { followUpChoices })}
          sendSurfaceId={sendSurfaceId}
          {...{ getSendCompletionGeneration, getComposerEditGeneration, inputRef }}
          agent={agent}
          sessionOptions={sessionOptions}
          onAttachImage={onAttachImage}
          onPasteImage={onPasteImage}
          {...(clipboard ? { clipboard } : {})}
          attachments={attachments}
          onRemoveAttachment={onRemoveAttachment}
          isAttaching={isAttaching}
          onMicPress={onMicPress}
          micActive={micActive}
          micStarting={micStarting}
          micProcessing={micProcessing}
          dictationMode={dictationMode}
          onMicPressIn={onMicPressIn}
          onMicPressOut={onMicPressOut}
          disabled={lockReason !== null}
          sendDisabled={expandedPromptOwnsSend && !queueOffline}
          placeholder={mobileNativeChatComposerPlaceholder(
            lockReason,
            turnIndicator?.afterStop,
            agent
          )}
          filePaths={filePaths}
          onNeedFiles={onNeedFiles}
          stop={
            canStop
              ? {
                  onStop,
                  held: agentWorking === true && turnIndicator?.stopRequestInFlight === true
                }
              : null
          }
        />
      )}
    </View>
  )
}
