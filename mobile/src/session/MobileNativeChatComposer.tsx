import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ActivityIndicator, Keyboard, Pressable, Text, type TextInput, View } from 'react-native'
import { ArrowUp, ListEnd, Plus, Zap } from 'lucide-react-native'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../platform/keyboard-persisting-taps'
import { dictationControlsCopy } from '../dictation/mobile-dictation-controls-copy'
import { useMobileNativeChatComposerDictation } from '../dictation/mobile-dictation-composer-context'
import { MobileDictationLiveContext } from '../dictation/mobile-dictation-live-context'
import {
  MobileDictationMicIcon,
  MobileDictationRetryButton
} from '../dictation/MobileDictationLiveControls'
import { MobileNativeChatDictationLeading } from '../dictation/MobileNativeChatDictationLeading'
import { readMobileDictationAnchor } from '../dictation/mobile-dictation-text-insertion'
import { useMobileDictationCancelDrop } from '../dictation/use-mobile-dictation-cancel-drop'
import { MobileNativeChatComposerMenu } from './MobileNativeChatComposerMenu'
import { MobileNativeChatComposerField } from './MobileNativeChatComposerField'
import { MobileNativeChatComposerAttachments } from './MobileNativeChatComposerAttachments'
import type { PendingNativeChatFile } from './mobile-native-chat-file-attachment'
import { ActionSheetModal } from '../components/ActionSheetModal'
import { mobileNativeChatAttachActions } from './mobile-native-chat-attach-actions'
import {
  MobileNativeChatSessionOptionPickers,
  type MobileNativeChatPickerPresentation,
  type MobileNativeChatSessionOptionPickersProps
} from './MobileNativeChatSessionOptionPickers'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import type { MobileComposerStructuredCatalog } from './mobile-native-chat-composer-menu'
import {
  useMobileNativeChatComposerMenu,
  type MobileComposerPeerSource
} from './use-mobile-native-chat-composer-menu'
import { keepHeldPressThroughLongPress } from './held-press-long-press'
import { mobileNativeChatComposerShowsStop } from './mobile-native-chat-composer-layout'
import { MobileNativeChatStopButton } from './MobileNativeChatStopButton'
import { mobileNativeChatComposerStyles as styles } from './mobile-native-chat-composer-styles'
import type { MobileChatFollowUpIntent } from './mobile-native-chat-follow-up-preference'
import type { ClipboardReader } from '../platform/clipboard'
import { isSlashCommandDraft } from '../../../src/shared/native-chat-slash-commands'

const NO_FILE_PATHS: string[] = []
const NO_ATTACHMENTS: PendingNativeChatImage[] = []
const NO_FILES: PendingNativeChatFile[] = []

/** What only a structured chat's composer has: the + sheet, files, and the session's skills. */
export type MobileNativeChatStructuredComposer = {
  catalog: MobileComposerStructuredCatalog
  /** The `/` menu opened, so the session's list is worth reading again. */
  onSlashMenuOpen: () => void
  /** Any file from the phone, uploaded to the host; absent where the host cannot take one. */
  onAttachFiles?: () => void
  onAttachPastedText?: (text: string) => boolean
  /** Files riding on the next send; one still uploading holds Send. */
  files: readonly PendingNativeChatFile[]
  onRemoveFile: (id: string) => void
  /** Where the `@@` menu reads its peers; absent where the host serves no consults. */
  peers?: MobileComposerPeerSource
}

type Props = {
  /** Lets the owner focus the field, e.g. after Edit moves a queued message into it. */
  inputRef?: React.RefObject<TextInput | null>
  /** Absent on a terminal-backed chat, whose + only adds photos and whose menu keeps its curated
   *  commands. */
  structured?: MobileNativeChatStructuredComposer | null
  /** Controlled composer text — owned by the parent so dictation can write to it. */
  value: string
  onChangeText: (text: string) => void
  onSend: (text: string, intent?: MobileChatFollowUpIntent) => Promise<boolean>
  followUpChoices?: boolean
  /** Changes whenever the route focuses a different chat composer surface. */
  sendSurfaceId: string
  /** Reads the retained route's focus generation without forcing a screen render. */
  getSendCompletionGeneration: () => number
  /** Reads user draft mutations owned above this renderable composer. */
  getComposerEditGeneration: () => number
  /** Active tab's agent — the slash autocomplete serves its command catalog. */
  agent?: string | null
  /** The model and mode pills and their drawers; null when the agent has no session-option catalog. */
  sessionOptions?: MobileNativeChatSessionOptionPickersProps | null
  onAttachImage?: () => void
  onPasteImage?: () => void
  clipboard?: ClipboardReader
  /** Images picked-and-uploaded but not yet sent — shown as removable thumbnails
   *  and ridden along on the next send (desktop native-chat parity). */
  attachments?: PendingNativeChatImage[]
  onRemoveAttachment?: (id: string) => void
  isAttaching?: boolean
  onMicPress?: () => void
  micActive?: boolean
  micStarting?: boolean
  micProcessing?: boolean
  /** Dictation trigger style — 'hold' uses press-in/out, 'toggle' uses tap. */
  dictationMode?: string
  onMicPressIn?: () => void
  onMicPressOut?: () => void
  disabled?: boolean
  /** Only Send is unavailable; typing, dictation and attachments still edit the draft. */
  sendDisabled?: boolean
  placeholder?: string
  filePaths?: string[]
  onNeedFiles?: (query: string) => void
  /** Set while the agent can be stopped; Stop takes Send's slot when Send can't deliver. */
  stop?: { onStop?: () => void; held: boolean } | null
}

export function MobileNativeChatComposer({
  inputRef,
  value,
  onChangeText,
  onSend,
  followUpChoices,
  sendSurfaceId,
  getSendCompletionGeneration,
  getComposerEditGeneration,
  agent = null,
  structured = null,
  sessionOptions,
  onAttachImage,
  onPasteImage,
  clipboard,
  attachments = NO_ATTACHMENTS,
  onRemoveAttachment,
  isAttaching = false,
  onMicPress,
  micActive = false,
  micStarting = false,
  micProcessing = false,
  dictationMode = 'toggle',
  onMicPressIn,
  onMicPressOut,
  disabled = false,
  sendDisabled = false,
  placeholder = 'Message, @files, /commands',
  filePaths = NO_FILE_PATHS,
  onNeedFiles,
  stop = null
}: Props): React.JSX.Element {
  useMobileColorScheme()
  const fallbackInputRef = useRef<TextInput>(null)
  const fieldRef = inputRef ?? fallbackInputRef
  const cancelRef = useRef<View>(null)
  const t = useMobileTranslation()
  const dictationLive = useContext(MobileDictationLiveContext)
  const keepsField = useKeyboardPersistingTaps('always')
  const releaseMic = useMobileDictationCancelDrop(cancelRef, dictationLive?.cancel, onMicPressOut)
  const [focused, setFocused] = useState(false)
  const [attachOpen, setAttachOpen] = useState(false)
  const [picker, setPicker] = useState<MobileNativeChatPickerPresentation | null>(null)
  const [sendMenu, setSendMenu] = useState<{ surface: string; draft: number } | null>(null)
  const request = sessionOptions?.controller.optionPickerRequest
  const [lastRequest, setLastRequest] = useState(request)
  if (request && lastRequest !== request) {
    setLastRequest(request)
    setPicker({ page: request.id, refocus: false })
  }
  const files = structured?.files ?? NO_FILES
  const menu = useMobileNativeChatComposerMenu({
    value,
    onChangeText,
    agent,
    structuredCatalog: structured?.catalog,
    filePaths,
    onNeedFiles,
    onSlashMenuOpen: structured?.onSlashMenuOpen,
    peers: structured?.peers,
    focusField: () => fieldRef.current?.focus()
  })
  const composerDictation = useMobileNativeChatComposerDictation({
    scope: sendSurfaceId,
    value,
    placeCaret: menu.placeCaret
  })
  const micLive = micActive || micStarting
  const dictationFailed = dictationLive?.failureReason != null
  const sendingRef = useRef(false)
  const mountedRef = useRef(true)
  const sendSurfaceIdRef = useRef(sendSurfaceId)
  const sendSurfaceGenerationRef = useRef(0)
  const pasteValueRef = useRef(value)
  useLayoutEffect(() => {
    pasteValueRef.current = value
  }, [value])
  useLayoutEffect(() => {
    if (sendSurfaceIdRef.current !== sendSurfaceId) {
      sendSurfaceIdRef.current = sendSurfaceId
      sendSurfaceGenerationRef.current += 1
    }
  }, [sendSurfaceId])
  const [sending, setSending] = useState(false)
  const sessionOptionDispatching = sessionOptions?.controller.pendingId != null
  const filesUploading = files.some((file) => file.path === null)
  const attachmentCount = attachments.length + files.length
  // An attachment alone is a valid send (desktop parity), so it rides even with no text.
  const canSend =
    (value.trim().length > 0 || attachmentCount > 0) &&
    !disabled &&
    !sendDisabled &&
    !sending &&
    !isAttaching &&
    !filesUploading &&
    !sessionOptionDispatching
  const showsStop = mobileNativeChatComposerShowsStop({
    canStop: stop !== null,
    sendBlocked: sendDisabled,
    canSend,
    editing: isAttaching || filesUploading || micLive || micProcessing,
    draft: value,
    attachmentCount
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      sendSurfaceGenerationRef.current += 1
    }
  }, [])

  const handleSend = async (intent?: MobileChatFollowUpIntent): Promise<void> => {
    if (!canSend || sendingRef.current) {
      return
    }
    sendingRef.current = true
    setSending(true)
    const sendSurfaceGeneration = sendSurfaceGenerationRef.current
    const sendCompletionGeneration = getSendCompletionGeneration()
    const composerEditGeneration = getComposerEditGeneration()
    try {
      // Raw, not trimmed: the send seam owns the wire trim, and a rejection has
      // to hand the user back exactly what they typed (#14819).
      const accepted = intent ? await onSend(value, intent) : await onSend(value)
      if (
        accepted &&
        mountedRef.current &&
        sendSurfaceGeneration === sendSurfaceGenerationRef.current &&
        sendCompletionGeneration === getSendCompletionGeneration() &&
        composerEditGeneration === getComposerEditGeneration()
      ) {
        menu.resetCursor()
        // Why: the turn is now the agent's — the keyboard would cover the reply.
        // A rejected send keeps it up so the handed-back draft stays editable.
        Keyboard.dismiss()
      }
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const canChooseDelivery = canSend && followUpChoices !== undefined && !isSlashCommandDraft(value)
  const sendMenuOpen =
    sendMenu?.surface === sendSurfaceId &&
    sendMenu.draft === getComposerEditGeneration() &&
    canChooseDelivery
  const openSendMenu = () => {
    setSendMenu({ surface: sendSurfaceId, draft: getComposerEditGeneration() })
  }
  const sendFromMenu = (intent: MobileChatFollowUpIntent) => {
    if (sendMenuOpen && followUpChoices) {
      void handleSend(intent)
    }
  }
  const [pasteFailedAt, setPasteFailedAt] = useState<string | null>(null)
  const pasteFromClipboard = async () => {
    if (!clipboard) {
      return
    }
    const origin = sendSurfaceGenerationRef.current
    try {
      const contents = await clipboard.contents()
      if (!mountedRef.current || origin !== sendSurfaceGenerationRef.current) {
        return
      }
      setPasteFailedAt(null)
      if (contents.text) {
        const text = await clipboard.readText()
        if (mountedRef.current && origin === sendSurfaceGenerationRef.current) {
          if (text && !structured?.onAttachPastedText?.(text)) {
            const draft = pasteValueRef.current
            onChangeText(draft ? `${draft}\n${text}` : text)
          }
        }
      } else if (contents.image) {
        onPasteImage?.()
      }
    } catch {
      setPasteFailedAt(sendSurfaceId)
    }
  }

  // A terminal-backed chat has only photos to add, so its + opens the library at once.
  const attachPress = structured ? () => setAttachOpen(true) : onAttachImage
  const attachLabel = structured ? 'Add to message' : 'Attach image'

  return (
    <View>
      {pasteFailedAt === sendSurfaceId ? (
        <Pressable accessibilityRole="button" onPress={() => void pasteFromClipboard()}>
          <Text style={{ color: colors.textSecondary }}>
            {t('session.chat.paste.retry', 'Could not read clipboard. Retry')}
          </Text>
        </Pressable>
      ) : null}
      {menu.rows.length > 0 ? (
        <MobileNativeChatComposerMenu rows={menu.rows} notes={menu.notes} onPick={menu.pick} />
      ) : null}
      <View style={styles.composerInset} testID="native-chat-composer-inset">
        <View style={styles.bar} testID="native-chat-composer">
          <MobileNativeChatComposerAttachments
            images={attachments}
            files={files}
            onRemoveImage={onRemoveAttachment}
            onRemoveFile={structured?.onRemoveFile}
          />
          <MobileNativeChatComposerField
            ref={fieldRef}
            value={value}
            skillToken={menu.skillToken}
            dictationPreview={composerDictation.preview}
            onChangeText={menu.onFieldChange}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onWebPaste={(event) => {
              if (disabled || isAttaching) {
                return
              }
              const text = event.clipboardData?.getData('text/plain') ?? ''
              if (text && structured?.onAttachPastedText?.(text)) {
                event.preventDefault()
              } else if (!text && onPasteImage && event.clipboardData?.types.includes('Files')) {
                event.preventDefault()
                onPasteImage()
              }
            }}
            // Controlled only transiently right after an autocomplete insert.
            selection={menu.pendingSelection ?? undefined}
            onSelectionChange={(e) => {
              composerDictation.readSelection(readMobileDictationAnchor(e, value))
              menu.onSelectionChange(e.nativeEvent.selection)
            }}
            placeholder={placeholder}
            placeholderTextColor={colors.textMuted}
            selectionColor={colors.accent}
            multiline
            // Why: never revoke `editable` — iOS resigns first responder on a focused
            // field, so a transient lock would yank the keyboard mid-typing (#10681).
            // The lock gates sending; the draft survives and rides the next send.
            textAlignVertical="top"
          />
          <View style={styles.actionRow} testID="native-chat-composer-actions">
            <MobileNativeChatDictationLeading
              micActive={micLive}
              micStarting={micStarting}
              micProcessing={micProcessing}
              cancelRef={cancelRef}
            >
              {attachPress ? (
                <Pressable
                  accessibilityLabel={attachLabel}
                  style={({ pressed }) => [styles.controlButton, pressed && styles.pressed]}
                  onPress={attachPress}
                  disabled={isAttaching || disabled}
                >
                  {isAttaching ? (
                    <ActivityIndicator size="small" color={colors.textSecondary} />
                  ) : (
                    <Plus size={19} color={colors.textPrimary} strokeWidth={2} />
                  )}
                </Pressable>
              ) : null}
              {sessionOptions ? (
                <MobileNativeChatSessionOptionPickers
                  key={sendSurfaceId}
                  {...sessionOptions}
                  sendInFlight={sending || isAttaching}
                  presentation={picker}
                  onNavigate={(page) => setPicker((current) => current && { ...current, page })}
                  onDrawerOpen={(page) => setPicker({ page, refocus: focused })}
                  onDrawerAfterClose={() => {
                    if (picker?.refocus) {
                      fieldRef.current?.focus()
                    }
                    setPicker(null)
                  }}
                />
              ) : null}
            </MobileNativeChatDictationLeading>
            <View style={styles.actionSpacer} />
            {dictationFailed && dictationLive ? (
              <MobileDictationRetryButton onRetry={dictationLive.retry} labelled />
            ) : (
              <>
                {onMicPress ? (
                  <Pressable
                    ref={keepsField}
                    accessibilityRole="button"
                    aria-busy={micStarting || micProcessing}
                    accessibilityLabel={dictationControlsCopy.mic(
                      { starting: micStarting, active: micLive, processing: micProcessing },
                      t
                    )}
                    style={({ pressed }) => [styles.ghostButton, pressed && styles.pressed]}
                    // Hold mode is walkie-talkie (press-in/out); toggle mode taps.
                    onPress={dictationMode === 'hold' ? undefined : onMicPress}
                    onPressIn={dictationMode === 'hold' ? onMicPressIn : undefined}
                    onPressOut={
                      dictationMode === 'hold'
                        ? dictationLive?.cancel
                          ? releaseMic
                          : onMicPressOut
                        : undefined
                    }
                    onLongPress={
                      dictationMode === 'hold' ? keepHeldPressThroughLongPress : undefined
                    }
                    disabled={disabled && !micLive && !micProcessing}
                  >
                    <MobileDictationMicIcon
                      active={micLive}
                      processing={micProcessing}
                      micSize={19}
                      micStroke={2}
                    />
                  </Pressable>
                ) : null}
                {showsStop && stop ? (
                  // Only this phone's own request holds Stop: a repeat is how a stuck stop escalates.
                  <MobileNativeChatStopButton onStop={stop.onStop} held={stop.held} />
                ) : (
                  <Pressable
                    accessibilityLabel="Send message"
                    style={({ pressed }) => [
                      styles.sendButton,
                      !canSend && styles.sendButtonDisabled,
                      pressed && canSend && styles.pressed
                    ]}
                    onPress={() => void handleSend()}
                    onLongPress={canChooseDelivery ? openSendMenu : undefined}
                    accessibilityHint={
                      canChooseDelivery
                        ? t('session.chat.sendChoices.hint', 'Hold to choose Queue or Steer')
                        : undefined
                    }
                    disabled={!canSend}
                  >
                    <ArrowUp
                      size={19}
                      color={canSend ? colors.bgBase : colors.textMuted}
                      strokeWidth={2.4}
                    />
                  </Pressable>
                )}
              </>
            )}
          </View>
        </View>
      </View>
      {structured ? (
        <ActionSheetModal
          visible={attachOpen}
          onClose={() => setAttachOpen(false)}
          actions={mobileNativeChatAttachActions({
            ...(disabled || isAttaching || !clipboard
              ? {}
              : { onPaste: () => void pasteFromClipboard() }),
            onPhotos: onAttachImage,
            onFiles: structured.onAttachFiles,
            onWorkspaceFile: menu.openFileMenu,
            onSkills: () => menu.openSlashMenu('skill'),
            onCommands: () => menu.openSlashMenu('command'),
            skillCount: menu.skillCount
          })}
        />
      ) : null}
      {sendMenu ? (
        <ActionSheetModal
          visible={sendMenuOpen}
          title={t('session.chat.sendChoices.title', 'Send this draft')}
          {...(followUpChoices
            ? {}
            : {
                message: t(
                  'session.chat.sendChoices.update',
                  'Update the host to choose how this draft is sent.'
                )
              })}
          onClose={() => setSendMenu(null)}
          actions={[
            {
              label: t('session.chat.sendChoices.queue', 'Queue'),
              icon: ListEnd,
              disabled: !followUpChoices,
              onPress: () => sendFromMenu('queue')
            },
            {
              label: t('session.chat.sendChoices.steer', 'Steer'),
              icon: Zap,
              disabled: !followUpChoices,
              onPress: () => sendFromMenu('steer')
            }
          ]}
        />
      ) : null}
    </View>
  )
}
