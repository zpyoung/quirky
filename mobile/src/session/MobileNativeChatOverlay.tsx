import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import {
  nativeChatReplyFor,
  readNativeChatReply,
  withNativeChatReply,
  type NativeChatReply
} from '../../../src/shared/native-chat-reply'
import { indexNativeChatSubagentDetails } from '../../../src/shared/native-chat-subagent-details'
import { agentJournalStatedTurns } from '../../../src/shared/native-chat-tool-call-revisions'
import { colors } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileChatOutbox } from './MobileChatOutbox'
import { MobileChatInterruptedContinue } from './MobileChatInterruptedContinue'
import { MobileNativeChatSubagentDetailsContext } from './mobile-native-chat-subagent-details-context'
import { MobileNativeChatChipAssetsContext } from './MobileNativeChatProse'
import {
  MobileNativeChatTaskSelectContext,
  useMobileNativeChatTaskSelection
} from './mobile-native-chat-task-select'
import { MobileNativeChatView, type MobileNativeChatInputLockReason } from './MobileNativeChatView'
import { foldMobileNativeChatMessages } from './mobile-native-chat-render-data'
import {
  mobileNativeChatLiveTaskReports,
  mobileNativeChatTaskStrip
} from './mobile-native-chat-task-roster'
import { useMobileNativeChatFoldReuse } from './mobile-native-chat-fold-reuse'
import { MobileNativeChatSuggestion } from './MobileNativeChatSuggestion'
import type { MobileNativeChatImageAttachments } from './use-mobile-native-chat-image-attachments'
import type { MobileNativeChatController } from './use-mobile-native-chat-controller'
import type { MobileNativeChatStructuredComposer } from './MobileNativeChatComposer'
import { useMobileNativeChatStreamingBubble } from './use-mobile-native-chat-streaming-bubble'
import { useMobileNativeChatComposerTray } from './use-mobile-native-chat-composer-tray'
import { useMobileNativeChatVisualRenderer } from './MobileNativeChatVisual'
import {
  MobileNativeChatExpandableContext,
  MobileNativeChatVisualContext
} from './mobile-native-chat-visual-context'
import { renderChatExpandable, renderSkillFileSheet } from './mobile-native-chat-sheet-renderers'
import { MobileNativeChatItemSourceContext } from './mobile-native-chat-item-read'
import { MobileNativeChatUndoRewind } from './MobileNativeChatUndoRewind'
import { MobileNativeChatSkillFileSheetContext } from './mobile-native-chat-skill-file-sheet-context'
import { useMobileNativeChatMessageDetail } from './use-mobile-native-chat-message-detail'
import {
  MobileNativeChatReplyRevealsContext,
  useMobileNativeChatReplyReveals
} from './mobile-native-chat-reply-reveals'
import { MobileNativeChatRowOverlaysHost } from './MobileNativeChatRowOverlaysHost'
import { MobileNativeChatSaveDecisionSheet } from './MobileNativeChatSaveDecisionSheet'
import type { ConsultItemOf } from './mobile-native-chat-consult-items'
import { tuiAgentDisplayName } from '../../../src/shared/tui-agent-display-names'
import {
  MobileNativeChatConsultContext,
  type MobileNativeChatConsult
} from './mobile-native-chat-consult-context'
import { parseChatForkCommand } from '../../../src/shared/agent-session-fork-command'
import { MobileChatForkActions } from './MobileChatForkActions'
import type { MobileChatFork } from './use-mobile-chat-fork'
import type { MobileChatFollowUpIntent } from './mobile-native-chat-follow-up-preference'
import { MobileNativeChatContextTools } from './MobileNativeChatContextTools'
import type { ClipboardReader } from '../platform/clipboard'

type Props = {
  controller: MobileNativeChatController
  /** Opens a tapped file reference (worktree-relative or absolute, optional
   *  :line(:col) suffix) through the shared tap-to-open flow. */
  onOpenFile: (pathText: string) => void
  /** Native-chat image attachments: picking adds a composer chip, and sending
   *  rides the pending images along with the message text (desktop parity). */
  images: MobileNativeChatImageAttachments
  clipboard?: ClipboardReader
  onPasteImage?: () => void
  /** A structured chat's + sheet, files and skills; null on a terminal-backed chat. */
  structuredComposer?: MobileNativeChatStructuredComposer | null
  onMicPress: (() => void) | undefined
  micActive: boolean
  micStarting?: boolean
  micProcessing?: boolean
  dictationMode: string | undefined
  onMicPressIn: () => void
  onMicPressOut: () => void
  inputLockReason: MobileNativeChatInputLockReason | null
  /** Latest send failure, rendered inline above the composer. */
  sendErrorMessage: string | null
  /** Drops that failure once a later send succeeds. */
  onClearSendError: () => void
  /** Stable host/worktree/tab identity for accepted-send completion fencing. */
  sendSurfaceId: string
  /** The agent session the tab holds; null until the tab's first one is known. */
  sessionId: string | null
  /** Reads the retained route's focus generation for accepted-send fencing. */
  getSendCompletionGeneration: () => number
  keyboardInset: number
  /** Drawn just above the composer, before the queued messages. */
  composerAccessory?: ReactNode
  transcriptHidden?: boolean
  /** Leaves out the model and permission pickers, for a chat whose engine and tools are fixed. */
  sessionOptionsHidden?: boolean
  /** Shows why a consult call didn't go through, where a failed send shows. */
  onConsultError?: (message: string) => void
  /** Opens a peer's session as a chat tab. */
  onOpenPeerSession?: (peerSessionId: string, peerName: string) => void
  fork?: MobileChatFork
  hostCommands?: { usage: (() => void) | null; mcp: (() => void) | null }
}

/** Keeps the terminal mounted underneath chat so its PTY subscription survives
 *  view toggles while the native surface owns the visible composer. Also owns
 *  the streaming gate: this component stays mounted across those toggles, while
 *  the chat list below it does not. */
export function MobileNativeChatOverlay({
  controller,
  onOpenFile,
  images,
  clipboard,
  onPasteImage,
  structuredComposer = null,
  onMicPress,
  micActive,
  micStarting = false,
  micProcessing = false,
  dictationMode,
  onMicPressIn,
  onMicPressOut,
  inputLockReason,
  sendErrorMessage,
  onClearSendError,
  sendSurfaceId,
  sessionId,
  getSendCompletionGeneration,
  keyboardInset,
  composerAccessory,
  transcriptHidden = false,
  sessionOptionsHidden = false,
  onConsultError,
  onOpenPeerSession,
  fork,
  hostCommands
}: Props): React.JSX.Element | null {
  useMobileColorScheme()
  const session = controller.nativeChatSession
  // The chat is drawn only with a resolved agent; the fallback never reaches the screen.
  const agent = controller.nativeChatAgent ?? ''
  const fullContent = useMobileNativeChatMessageDetail(
    session.messages,
    controller.nativeChatItemSource
  )
  const childViews = controller.nativeChatBackgroundTasks?.view.children
  const subagentDetails = useMemo(
    () => indexNativeChatSubagentDetails(fullContent.messages, childViews),
    [fullContent.messages, childViews]
  )
  const journalItems = controller.nativeChatTurnJournal?.items
  const statedTurns = useMemo(() => agentJournalStatedTurns(journalItems), [journalItems])
  const folded = useMobileNativeChatFoldReuse(
    useMemo(
      () =>
        foldMobileNativeChatMessages(
          fullContent.messages,
          agent,
          controller.nativeChatReceipts,
          statedTurns
        ),
      [fullContent.messages, agent, controller.nativeChatReceipts, statedTurns]
    ),
    sendSurfaceId
  )
  const streaming = useMobileNativeChatStreamingBubble(
    folded,
    controller.nativeChatStreamingText,
    controller.nativeChatStreamScopeKey,
    controller.nativeChatStreamLive
  )
  const backgroundView = controller.nativeChatBackgroundTasks?.view ?? null
  const taskLive = useMemo(() => mobileNativeChatLiveTaskReports(backgroundView), [backgroundView])
  const taskStrip = useMemo(
    () =>
      mobileNativeChatTaskStrip({
        messages: folded,
        live: taskLive,
        prompts: controller.nativeChatTaskPrompts
      }),
    [folded, taskLive, controller.nativeChatTaskPrompts]
  )
  const queued = controller.nativeChatQueued
  const taskSelection = useMobileNativeChatTaskSelection(controller.openNativeChatPrompt)
  const composerTray = useMobileNativeChatComposerTray({
    queued: {
      cards: queued.cards,
      onSend: queued.send,
      onSendAll: queued.sendAll,
      sendAllSupported: queued.sendAllSupported,
      onDelete: queued.delete,
      onClearAll: queued.clear,
      onEdit: queued.edit,
      editor: queued.editor,
      pause: queued.pause,
      onResume: queued.resume,
      sessionKey: queued.sessionKey,
      // Nothing steers into a turn a Stop is ending; the host holds such a send until it ends.
      // The indicator's `stopping` is the display status, decided once in the session hook.
      steerHeld: controller.nativeChatTurnIndicator?.stopping === true
    },
    backgroundTasks: controller.nativeChatBackgroundTasks,
    taskStrip,
    onOpenPrompt: controller.openNativeChatPrompt,
    revealedTask: taskSelection.revealed
  })
  const hasForkActions =
    fork !== undefined && !transcriptHidden && !controller.nativeChatConsult?.peerSession
  const composer = useMemo(() => {
    if (!structuredComposer || !hostCommands) {
      return structuredComposer
    }
    return {
      ...structuredComposer,
      catalog: {
        ...structuredComposer.catalog,
        surfaceCommands: [
          ...(hostCommands.usage ? [{ name: 'usage', description: 'View account usage' }] : []),
          ...(hostCommands.mcp ? [{ name: 'mcp', description: 'Show host MCP servers' }] : [])
        ]
      }
    }
  }, [hostCommands, structuredComposer])
  const send = async (text: string, intent?: MobileChatFollowUpIntent): Promise<boolean> => {
    const deviceCommand = text.trim()
    if (hostCommands && (deviceCommand === '/usage' || deviceCommand === '/mcp')) {
      if (images.attachments.length || images.isAttaching || structuredComposer?.files.length) {
        onConsultError?.('Remove attachments before using this chat command.')
        return false
      }
      const run = deviceCommand === '/usage' ? hostCommands.usage : hostCommands.mcp
      if (!run) {
        onConsultError?.(
          deviceCommand === '/usage'
            ? 'Open Accounts on the computer running this chat.'
            : 'MCP servers are not available from this host.'
        )
        return false
      }
      controller.setChatComposerText((draft) => (draft === text ? '' : draft))
      run()
      return true
    }
    const command = hasForkActions && fork.supported ? parseChatForkCommand(text) : null
    if (!command || !fork) {
      return intent ? images.sendNativeChat(text, intent) : images.sendNativeChat(text)
    }
    if (images.attachments.length || images.isAttaching || structuredComposer?.files.length) {
      fork.reportError('Fork commands take text only. Remove the attachments before sending.')
      return false
    }
    if (command.kind === 'fork' && command.extra) {
      fork.reportError('Send /fork on its own, or use /btw to ask a side question.')
      return false
    }
    const generation = getSendCompletionGeneration()
    const edit = controller.getChatComposerEditGeneration()
    const accepted = await fork.run(
      command.kind === 'side' ? { sideQuestion: command.question } : {}
    )
    if (
      accepted &&
      getSendCompletionGeneration() === generation &&
      controller.getChatComposerEditGeneration() === edit
    ) {
      controller.setChatComposerText((draft) => (draft === text ? '' : draft))
    }
    return accepted
  }
  const snapshotLabelStyle = controller.nativeChatSavedAt == null ? undefined : snapshotStyles.label
  const undoSource = controller.nativeChatRewindUndoSource
  const interruptedContinue = controller.nativeChatInterruptedContinue
  const turnItems = controller.nativeChatTurnJournal?.items
  const canQuote =
    controller.nativeChatStructured &&
    !controller.nativeChatConsult?.peerSession &&
    !controller.nativeChatAsk &&
    !controller.nativeChatQuestion &&
    !controller.nativeChatPermission &&
    inputLockReason === null
  const undoBusy =
    controller.nativeChatAgentWorking ||
    Boolean(controller.nativeChatPermission || controller.nativeChatQuestion)
  const trayWithAccessory = useMemo(
    () =>
      composerAccessory ||
      hasForkActions ||
      controller.nativeChatOffline ||
      controller.nativeChatOutbox?.cards.length ||
      controller.nativeChatSavedAt != null ||
      interruptedContinue ||
      turnItems ||
      undoSource
        ? {
            ...composerTray,
            content: (
              <>
                {hasForkActions ? (
                  <MobileChatForkActions
                    fork={fork}
                    onSide={() =>
                      controller.setChatComposerText((draft) =>
                        parseChatForkCommand(draft)?.kind === 'side' ? draft : `/btw ${draft}`
                      )
                    }
                  />
                ) : null}
                {turnItems && !transcriptHidden ? (
                  <MobileNativeChatContextTools
                    key={sendSurfaceId}
                    items={turnItems}
                    messages={session.messages}
                    onOpenFile={onOpenFile}
                    {...(canQuote
                      ? {
                          onQuote: (text: string) => {
                            const reply = nativeChatReplyFor(
                              text,
                              tuiAgentDisplayName(agent) ?? agent
                            )
                            if (reply) {
                              controller.setChatComposerText((draft) =>
                                withNativeChatReply(
                                  readNativeChatReply(draft)?.text ?? draft,
                                  reply
                                )
                              )
                            }
                          }
                        }
                      : {})}
                  />
                ) : null}
                {composerAccessory}
                {interruptedContinue && !controller.nativeChatConsult?.peerSession ? (
                  <MobileChatInterruptedContinue
                    action={interruptedContinue}
                    locked={inputLockReason !== null || controller.nativeChatOutbox?.idle === false}
                  />
                ) : null}
                {controller.nativeChatSavedAt != null ? (
                  <Text style={snapshotLabelStyle}>
                    Last saved {new Date(controller.nativeChatSavedAt).toLocaleString()}
                  </Text>
                ) : null}
                {controller.nativeChatOutbox ? (
                  <MobileChatOutbox outbox={controller.nativeChatOutbox} />
                ) : null}
                {undoSource ? (
                  <MobileNativeChatUndoRewind
                    key={`${undoSource.sessionId}:${undoSource.epoch}`}
                    source={undoSource}
                    busy={undoBusy}
                  />
                ) : null}
                {composerTray.content}
              </>
            )
          }
        : composerTray,
    [
      agent,
      canQuote,
      composerAccessory,
      composerTray,
      controller.nativeChatConsult?.peerSession,
      controller.nativeChatOutbox?.idle,
      controller.nativeChatOffline,
      controller.nativeChatOutbox,
      controller.nativeChatSavedAt,
      controller.setChatComposerText,
      fork,
      hasForkActions,
      inputLockReason,
      interruptedContinue,
      snapshotLabelStyle,
      onOpenFile,
      sendSurfaceId,
      session.messages,
      transcriptHidden,
      turnItems,
      undoBusy,
      undoSource
    ]
  )
  const visuals = useMobileNativeChatVisualRenderer(controller.nativeChatVisualSource)
  const replyReveals = useMobileNativeChatReplyReveals(folded, streaming !== null, sendSurfaceId)
  const { chatComposerText, setChatComposerText } = controller
  const suggestion =
    chatComposerText === '' &&
    !controller.nativeChatOffline &&
    !controller.chatPending.length &&
    !controller.nativeChatAsk &&
    !controller.nativeChatPermission &&
    !controller.nativeChatQuestion &&
    !micActive &&
    !micStarting &&
    !micProcessing &&
    !images.attachments.length &&
    !inputLockReason &&
    !transcriptHidden &&
    !controller.nativeChatConsult?.peerSession
      ? controller.nativeChatPromptSuggestion
      : undefined
  const putReplyInComposer = useCallback(
    (reply: NativeChatReply): void => {
      setChatComposerText(
        withNativeChatReply(readNativeChatReply(chatComposerText)?.text ?? chatComposerText, reply)
      )
    },
    [chatComposerText, setChatComposerText]
  )
  const itemSource = controller.nativeChatItemSource
  const detailSource = useMemo(
    () => (itemSource ? { ...itemSource, messageDetail: fullContent.detail } : null),
    [itemSource, fullContent.detail]
  )
  const consultActions = controller.nativeChatConsult?.actions ?? null
  // held with its chat, so switching chats never shows another chat's debate in the sheet
  const [savingDecision, setSavingDecision] = useState<{
    round: ConsultItemOf<'debate-round'>
    surfaceId: string
  } | null>(null)
  const consult = useMemo<MobileNativeChatConsult | null>(
    () =>
      consultActions
        ? {
            actions: consultActions,
            leadLabel: tuiAgentDisplayName(agent) ?? (agent === '' ? 'the lead' : agent),
            openPeerSession: onOpenPeerSession ?? null,
            openSaveDecision: (round) => setSavingDecision({ round, surfaceId: sendSurfaceId }),
            reportError: onConsultError ?? (() => {})
          }
        : null,
    [agent, consultActions, onConsultError, onOpenPeerSession, sendSurfaceId]
  )
  if (!controller.showNativeChat) {
    return null
  }
  return (
    <MobileNativeChatRowOverlaysHost
      conversation={{ surfaceId: sendSurfaceId, sessionId }}
      attachmentSource={controller.nativeChatAttachmentSource}
      {...(hasForkActions ? { fork } : {})}
      {...(!transcriptHidden &&
      !controller.nativeChatConsult?.peerSession &&
      controller.nativeChatRewind
        ? { rewind: controller.nativeChatRewind }
        : {})}
      {...(controller.nativeChatStructured &&
      !controller.nativeChatConsult?.peerSession &&
      !controller.nativeChatAsk &&
      !controller.nativeChatQuestion &&
      !controller.nativeChatPermission &&
      inputLockReason === null
        ? { onReply: putReplyInComposer, replyAgent: tuiAgentDisplayName(agent) ?? agent }
        : {})}
    >
      <View style={styles.overlay}>
        <MobileNativeChatTaskSelectContext.Provider value={taskSelection.select}>
          <MobileNativeChatSubagentDetailsContext.Provider value={subagentDetails}>
            <MobileNativeChatVisualContext.Provider value={visuals}>
              <MobileNativeChatExpandableContext.Provider value={renderChatExpandable}>
                <MobileNativeChatSkillFileSheetContext.Provider value={renderSkillFileSheet}>
                  <MobileNativeChatItemSourceContext.Provider value={detailSource}>
                    <MobileNativeChatReplyRevealsContext.Provider value={replyReveals}>
                      <MobileNativeChatConsultContext.Provider value={consult}>
                        <MobileNativeChatChipAssetsContext.Provider
                          value={controller.nativeChatChipAssets ?? null}
                        >
                          <MobileNativeChatView
                            messages={session.messages}
                            folded={folded}
                            status={session.status}
                            error={session.error}
                            readFailedFinally={
                              !controller.nativeChatOffline && session.readFailedFinally === true
                            }
                            agent={controller.nativeChatAgent}
                            agentWorking={controller.nativeChatAgentWorking}
                            canStop={controller.nativeChatCanStop}
                            structuredActivityUi={controller.nativeChatStructured}
                            turnIndicator={controller.nativeChatTurnIndicator}
                            workingStartedAt={controller.nativeChatWorkingStartedAt}
                            settledTurns={controller.nativeChatSettledTurns}
                            {...(controller.nativeChatWorkDetail
                              ? { workDetail: controller.nativeChatWorkDetail }
                              : {})}
                            {...(controller.nativeChatBackgroundTasks?.hostClockOffsetMs ===
                            undefined
                              ? {}
                              : {
                                  hostClockOffsetMs:
                                    controller.nativeChatBackgroundTasks.hostClockOffsetMs
                                })}
                            turnJournal={controller.nativeChatTurnJournal}
                            receipts={controller.nativeChatReceipts}
                            taskLive={taskLive}
                            taskPrompts={controller.nativeChatTaskPrompts}
                            actionablePromptIds={controller.nativeChatActionablePromptIds}
                            streaming={streaming}
                            onStop={controller.handleNativeChatStop}
                            ask={controller.nativeChatAsk}
                            askKey={controller.nativeChatAskKey}
                            promptKey={controller.nativeChatPromptKey}
                            onDismissAsk={controller.dismissNativeChatAsk}
                            onAnswerAsk={controller.handleNativeChatAnswerAsk}
                            onCancelAsk={controller.handleNativeChatCancelAsk}
                            onCancelPrompt={controller.handleNativeChatCancelPrompt}
                            onCollapseAsk={controller.collapseNativeChatAsk}
                            onCollapsePrompt={controller.collapseNativeChatPrompt}
                            collapsedPrompt={controller.nativeChatCollapsedPrompt}
                            question={controller.nativeChatQuestion}
                            onAnswerQuestion={controller.handleNativeChatQuestionAnswer}
                            permission={controller.nativeChatPermission}
                            onRespondPermission={controller.handleNativeChatRespondPermission}
                            composerTray={
                              suggestion
                                ? {
                                    ...trayWithAccessory,
                                    content: (
                                      <>
                                        {trayWithAccessory.content}
                                        <MobileNativeChatSuggestion
                                          key={`${sendSurfaceId}:${suggestion.turnItemId}`}
                                          text={suggestion.text}
                                          setDraft={setChatComposerText}
                                        />
                                      </>
                                    )
                                  }
                                : trayWithAccessory
                            }
                            onOpenFile={onOpenFile}
                            hasMore={session.hasMore}
                            olderPages={session.olderPages}
                            onLoadEarlier={session.loadEarlier}
                            onSend={hasForkActions || hostCommands ? send : images.sendNativeChat}
                            {...(controller.nativeChatFollowUpChoices === undefined
                              ? {}
                              : { followUpChoices: controller.nativeChatFollowUpChoices })}
                            sendSurfaceId={sendSurfaceId}
                            getSendCompletionGeneration={getSendCompletionGeneration}
                            getComposerEditGeneration={controller.getChatComposerEditGeneration}
                            pending={controller.chatPending}
                            imagePreviewsByMessageId={controller.chatImagePreviewsByMessageId}
                            composerText={controller.chatComposerText}
                            onComposerTextChange={controller.setChatComposerText}
                            onAttachImage={
                              controller.nativeChatAcceptsImages
                                ? () => void images.attachImage('library')
                                : undefined
                            }
                            {...(clipboard ? { clipboard } : {})}
                            onPasteImage={
                              controller.nativeChatAcceptsImages ? onPasteImage : undefined
                            }
                            attachments={images.attachments}
                            onRemoveAttachment={images.removeAttachment}
                            isAttaching={images.isAttaching}
                            onMicPress={onMicPress}
                            micActive={micActive}
                            micStarting={micStarting}
                            micProcessing={micProcessing}
                            dictationMode={dictationMode}
                            onMicPressIn={onMicPressIn}
                            onMicPressOut={onMicPressOut}
                            inputLockReason={controller.nativeChatOffline ? null : inputLockReason}
                            queueOffline={controller.nativeChatOffline}
                            sendErrorMessage={sendErrorMessage}
                            onClearSendError={onClearSendError}
                            filePaths={controller.nativeChatFilePaths}
                            onNeedFiles={controller.loadNativeChatFiles}
                            sessionOptions={
                              sessionOptionsHidden ? null : controller.nativeChatSessionOptions
                            }
                            structuredComposer={composer}
                            keyboardInset={keyboardInset}
                            transcriptHidden={transcriptHidden}
                            peerSession={controller.nativeChatConsult?.peerSession}
                            readPositionSource={controller.nativeChatReadPositionSource ?? null}
                          />
                        </MobileNativeChatChipAssetsContext.Provider>
                      </MobileNativeChatConsultContext.Provider>
                    </MobileNativeChatReplyRevealsContext.Provider>
                  </MobileNativeChatItemSourceContext.Provider>
                </MobileNativeChatSkillFileSheetContext.Provider>
              </MobileNativeChatExpandableContext.Provider>
            </MobileNativeChatVisualContext.Provider>
          </MobileNativeChatSubagentDetailsContext.Provider>
        </MobileNativeChatTaskSelectContext.Provider>
      </View>
      {consult && savingDecision?.surfaceId === sendSurfaceId ? (
        <MobileNativeChatSaveDecisionSheet
          round={savingDecision.round}
          items={controller.nativeChatTurnJournal?.items ?? []}
          leadLabel={consult.leadLabel}
          actions={consult.actions}
          reportError={consult.reportError}
          onClose={() => setSavingDecision(null)}
        />
      ) : null}
    </MobileNativeChatRowOverlaysHost>
  )
}

const styles = StyleSheet.create({
  overlay: StyleSheet.absoluteFillObject
})

const snapshotStyles = themedStyleSheet(() => ({
  label: { color: colors.textMuted, paddingHorizontal: 12, paddingVertical: 4, fontSize: 12 }
}))
