import { translate } from '@/i18n/i18n'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import { useImeEnterGestureOwnership } from '@/lib/ime-composition-keyboard-event'
import { cn } from '@/lib/utils'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { AttachButton, DebateButton, SendButton, StopButton } from './controls'
import { useComposerDictation } from './use-composer-dictation'
import { useComposerDraftSync } from './use-composer-draft-sync'
import { useComposerSend } from './use-composer-send'
import { ComposerEditor } from './editor/ComposerEditor'
import type { ComposerEditorHandle, Trigger } from './editor/types'
import { useComposerDraftText } from './composer-draft'
import {
  switchArgumentQuery,
  type ComposerCommand,
  type LocalCommandName
} from './composer-commands'
import type {
  ComposerHandle,
  ComposerProps,
  ComposerSettings,
  ComposerSubmit
} from './composer-types'
import { ImageChip } from './ImageChip'
import { useFileSearch } from './Mentions'
import { QueuedList } from './QueuedList'
import { InteractionModeButton } from './InteractionModeButton'
import { useComposerProfile } from './use-composer-profile'
import { skillMenuNotes } from './skill-menu-notes'
import { agentsMatchingMention } from './composer-agent-mentions'
import {
  agentMentionSuggestions,
  fileSuggestions,
  pickableIndex,
  slashSuggestions,
  SuggestionList,
  suggestionListLabel,
  switchArgumentSuggestions,
  type Suggestion
} from './SuggestionList'
import { composerSuggestionActions } from './composer-suggestion-actions'
import { useComposerAttachments } from './use-composer-attachments'
import { ComposerAttachmentTray, ComposerSendWait } from './ComposerAttachmentTray'
import { useChatAnnotationDestination } from './use-chat-annotation-destination'
import { useComposerForkCommand } from './use-composer-fork-command'
import { usePeerSuggestions } from './use-peer-suggestions'
import './composer.css'

const NO_COMMANDS: readonly ComposerCommand[] = []
const NO_WORKSPACE = { terminalTabId: '' } as const

/**
 * The CodeMirror message composer, in two modes. `chat` is the structured chat's: the queue above the
 * card, the model and mode chips (Plan is one of the modes where the session has it), and Stop while the agent works. `terminal`
 * is the dock under an agent terminal: the same editor, pills, suggestions and attachments, with no
 * queue or settings chips, and sends held while `quarantined`.
 *
 * Enter sends, Shift+Enter inserts a newline, and neither acts while an IME composition is live. The
 * draft lives in the shared draft store under `draftScopeKey` and is cleared only once `onSubmit`
 * does not answer `false`.
 */
export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(props, ref) {
  return <ComposerPane key={props.draftScopeKey} {...props} ref={ref} />
})

const ComposerPane = forwardRef<ComposerHandle, ComposerProps>(function ComposerPane(
  {
    mode,
    onSubmit,
    queue,
    settings,
    fixedPermissionLabel,
    engineChoice,
    draftScopeKey,
    onUnsentTextEdit,
    disabled = false,
    acceptsImages,
    cancelHeldCommand,
    commands = NO_COMMANDS,
    onRunCommand,
    fork,
    planModeAvailable = false,
    harness,
    peers,
    debate,
    autoFocus = false,
    working = false,
    canStop = false,
    onStop,
    onDismissReply,
    quarantined = false,
    quarantineReason = 'Input is paused while the terminal reconnects.',
    queueMove,
    workspace,
    mentions,
    sendKey = 'enter',
    agentLabel = 'the agent',
    idlePlaceholder
  },
  ref
) {
  const chat = mode === 'chat'
  const imagesOn = acceptsImages !== false
  const ime = useImeEnterGestureOwnership()
  const editor = useRef<ComposerEditorHandle>(null)
  const { text, setText, subscribe } = useComposerDraftText(draftScopeKey)
  const dictatedDraft = useRef<string | null>(null)
  const markDictated = useCallback((value: string) => {
    dictatedDraft.current = value
  }, [])
  const submitWithOrigin = useCallback<ComposerSubmit>(
    (value, parts, options) => {
      const dictated = dictatedDraft.current === value
      dictatedDraft.current = null
      if (dictated && options?.intent !== 'steer') {
        return onSubmit(value, parts, { intent: 'send', dictated: true })
      }
      return options ? onSubmit(value, parts, options) : onSubmit(value, parts)
    },
    [onSubmit]
  )
  const initialText = useRef(text)
  const [trigger, setTrigger] = useState<Trigger | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [notice, setNoticeText] = useState<string | null>(null)
  const [focused, setFocused] = useState(false)
  const lastQuery = useRef('')
  const setNotice = useCallback((next: string | null) => setNoticeText(next), [])
  const chatSettings: ComposerSettings | undefined = chat ? settings : undefined
  const {
    permissionFixed,
    pickerOpen,
    openPicker,
    runPickerCommand,
    cyclePermissionMode,
    profileControls
  } = useComposerProfile({
    chat,
    settings: chatSettings,
    fixedPermissionLabel,
    engineChoice,
    harness,
    planModeAvailable,
    setNotice
  })

  const replaceText = useCallback(
    (next: string) => {
      editor.current?.setValue(next)
      setText(next)
    },
    [setText]
  )
  const attachments = useComposerAttachments({
    scopeKey: draftScopeKey,
    mode,
    workspace,
    acceptsImages: imagesOn,
    disabled,
    ime,
    editor,
    replaceText,
    setNotice
  })
  const { images } = attachments
  useChatAnnotationDestination({
    scope: draftScopeKey,
    enabled:
      chat &&
      imagesOn &&
      !disabled &&
      !quarantined &&
      workspace?.structuredSession !== undefined &&
      workspace.structuredSession.sessionPending !== true,
    resolveOwner: attachments.resolveAttachmentOwner,
    reserve: attachments.reserveAttachment,
    drop: attachments.dropAttachment
  })

  const { syncFromStore, draftTextOf, removeAcceptedDraft, showsDraft } = useComposerDraftSync({
    scope: draftScopeKey,
    editor,
    isComposing: ime.isComposing,
    subscribe
  })

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        // A late reveal request must not dismiss the picker's portaled draft.
        if (!pickerOpen) {
          editor.current?.focus()
        }
      },
      openHarnessPicker: () => openPicker('harness')
    }),
    [openPicker, pickerOpen]
  )

  useEffect(() => {
    if (!autoFocus) {
      return
    }
    editor.current?.focus()
    // a window that regains focus lands on the body, never on the docked composer
    const refocus = () => {
      const current = document.activeElement
      if (!current || current === document.body) {
        editor.current?.focus()
      }
    }
    window.addEventListener('focus', refocus)
    return () => window.removeEventListener('focus', refocus)
  }, [autoFocus])

  const search = useFileSearch(
    workspace ?? NO_WORKSPACE,
    workspace !== undefined && trigger?.kind === '@' ? trigger.query : null
  )

  const stop = useCallback(() => {
    if (working && canStop) {
      onStop?.()
    }
  }, [canStop, onStop, working])

  const forkCommand = useComposerForkCommand({
    fork,
    commands,
    working,
    hasImages: images.length > 0,
    editor,
    scopeKey: draftScopeKey,
    dismissPicker: () => setTrigger(null),
    setNotice
  })

  const {
    interaction,
    interactionAvailable,
    planning,
    pickInteractionMode,
    submit,
    submitting,
    waiting,
    cancelWaiting
  } = useComposerSend({
    chat,
    settings,
    disabled,
    quarantined,
    editor,
    images,
    commands,
    workspace,
    draftScopeKey,
    queue,
    submitFork: forkCommand.submit,
    runPickerCommand,
    onRunCommand,
    setTrigger,
    setNotice,
    onSubmit: submitWithOrigin,
    notice,
    resolveOwner: attachments.resolveAttachmentOwner,
    isComposing: ime.isComposing,
    showsDraft,
    removeAcceptedDraft
  })
  const dictation = useComposerDictation({
    editor,
    draftScopeKey,
    disabled,
    submit,
    onInserted: chat ? markDictated : undefined
  })

  const localCommands = useMemo(() => {
    const available = new Set<LocalCommandName>()
    if (chat && settings) {
      available.add('model').add('effort')
      if (!permissionFixed) {
        available.add('mode')
      }
    }
    if (interactionAvailable) {
      available.add('plan')
      if (workspace?.agent === 'codex') {
        available.add('default')
      }
    }
    if (chat && working && canStop && onStop) {
      available.add('stop')
    }
    if (chat && harness) {
      available.add('switch')
    }
    return available
  }, [
    canStop,
    chat,
    harness,
    interactionAvailable,
    onStop,
    permissionFixed,
    settings,
    working,
    workspace?.agent
  ])
  const slashCommands = useMemo(
    () =>
      forkCommand.rows.filter(
        (command) => command.kind !== 'host' || command.forkCommand || onRunCommand !== undefined
      ),
    [forkCommand.rows, onRunCommand]
  )

  const listKey = trigger ? `${trigger.kind}:${trigger.from}` : null
  const listOpen = trigger !== null && listKey !== dismissed
  const agentListKey = listOpen && trigger.kind === '@@' ? listKey : null
  const refreshMentions = mentions?.refresh
  useEffect(() => {
    if (agentListKey !== null) {
      refreshMentions?.()
    }
  }, [agentListKey, refreshMentions])
  const peerItems = usePeerSuggestions({
    source: peers,
    open: listOpen && trigger.kind === '@@',
    query: trigger?.kind === '@@' ? trigger.query : ''
  })
  const items: Suggestion[] = !listOpen
    ? []
    : trigger.kind === '@@'
      ? [
          ...(mentions
            ? agentMentionSuggestions(
                agentsMatchingMention(mentions.agents, trigger.query),
                queueMove && executionHostIdForStructuredTarget(queueMove.target)
              )
            : []),
          ...peerItems
        ]
      : trigger.kind === '@'
        ? workspace
          ? fileSuggestions(search.items)
          : []
        : (switchArgumentSuggestions(trigger.query, harness) ??
          slashSuggestions(
            text.slice(0, trigger.from).trim() === ''
              ? slashCommands
              : slashCommands.filter((command) => !command.forkCommand),
            trigger.query,
            localCommands
          ))
  const activeRow = pickableIndex(items, Math.min(active, Math.max(items.length - 1, 0)))
  const switchListOpen =
    listOpen && trigger.kind === '/' && switchArgumentQuery(trigger.query) !== null
  const menuNotes =
    listOpen && trigger.kind === '/' && !switchListOpen
      ? skillMenuNotes(slashCommands, items)
      : null
  useEffect(() => {
    if (switchListOpen) {
      for (const row of harness?.harnesses ?? []) {
        if (!row.isCurrent && row.unavailableReason === null) {
          harness?.prepare(row.agent)
        }
      }
    }
  }, [harness, switchListOpen])

  const { choose, navigate } = composerSuggestionActions({
    editor,
    text,
    trigger,
    replaceText,
    setTrigger,
    submit,
    harness,
    onRunCommand,
    openPicker,
    stop,
    runPickerCommand,
    draftScopeKey,
    pickInteractionMode,
    items,
    activeRow,
    listKey,
    listOpen,
    setDismissed,
    setActive
  })

  const trackTrigger = (detected: Trigger | null) => {
    // without a peer or chat picker `@@x` reads as the file trigger it was before peers existed
    const next =
      detected?.kind === '@@' && peers === undefined && mentions === undefined
        ? { ...detected, kind: '@' as const, query: `@${detected.query}` }
        : detected
    setTrigger(next)
    if (next === null) {
      setDismissed(null)
    }
    const query = next ? `${next.kind}${next.query}` : ''
    if (query !== lastQuery.current) {
      setActive(0)
    }
    lastQuery.current = query
  }

  const sendHeld = quarantined || disabled
  const canSend = text.trim() !== '' || images.length > 0
  const openingFork = forkCommand.openingDraft !== null && forkCommand.openingDraft === text
  const attached = listOpen || (chat && (queue?.cards.length ?? 0) > 0)
  const placeholder = working
    ? sendKey === 'mod-enter'
      ? 'Queue a follow-up… (Cmd+Enter queues, Shift+Cmd+Enter steers)'
      : 'Queue a follow-up… (Enter queues, Cmd+Enter steers)'
    : (idlePlaceholder ??
      `Message ${agentLabel}… (/ for commands${workspace ? ', @ for files' : ''}${mentions || peers ? ', @@ for agents' : ''})`)

  const lastQueued = queue?.cards.at(-1)

  return (
    <div className={cn(chat ? 'bg-chat-canvas px-3 pt-2 pb-4 sm:px-4' : 'p-1.5')}>
      <div className="mx-auto flex w-full max-w-(--chat-content-max-width) min-w-0 flex-col">
        {listOpen ? (
          <SuggestionList
            items={items}
            active={activeRow}
            label={suggestionListLabel(trigger?.kind, Boolean(mentions))}
            empty={
              trigger?.kind === '@@'
                ? mentions
                  ? translate('components.chat.composer.agentsEmpty', 'No chats or peers to pick')
                  : translate('components.chat.composer.peersEmpty', 'No peers to pick')
                : trigger?.kind === '@'
                  ? 'No matching files'
                  : `No commands match "/${trigger?.query ?? ''}". Enter sends it as text.`
            }
            {...(trigger?.kind === '@' && search.unavailable
              ? { unavailable: 'File search unavailable' }
              : {})}
            notes={menuNotes}
            engine={agentLabel}
            onPick={choose}
          />
        ) : chat && queue ? (
          <QueuedList queue={queue} working={working} {...(queueMove ? { move: queueMove } : {})} />
        ) : null}
        <div
          ref={dictation.rootRef}
          className={cn(
            'flex min-w-0 flex-col gap-1.5 border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs',
            attached ? 'rounded-b-xl rounded-t-none' : 'rounded-xl',
            (focused || working) && 'border-ring'
          )}
          data-composer-mode={mode}
          onFocusCapture={() => setFocused(true)}
          onBlurCapture={() => setFocused(false)}
        >
          {chat ? (
            <ComposerAttachmentTray
              images={images}
              text={text}
              remove={(id) => {
                cancelWaiting()
                attachments.removeImage(id)
              }}
            />
          ) : imagesOn && images.length > 0 ? (
            <div
              className="flex flex-wrap gap-1.5"
              aria-label={translate('components.chat.composer.attachments', 'Attachments')}
            >
              {images.map((image) => (
                <ImageChip
                  key={image.id}
                  name={
                    image.pending
                      ? (image.pendingName ?? 'Saving image…')
                      : (image.unavailableName ?? image.path.slice(image.path.lastIndexOf('/') + 1))
                  }
                  {...(image.previewUrl ? { preview: image.previewUrl } : {})}
                  pending={image.pending === true}
                  onRemove={() => attachments.removeImage(image.id)}
                />
              ))}
            </div>
          ) : null}
          {cancelHeldCommand ? (
            <ComposerSendWait
              cancel={cancelHeldCommand}
              reason={translate(
                'components.chat.composer.commandWaiting',
                'Waiting for the chat to load before sending…'
              )}
            />
          ) : waiting ? (
            <ComposerSendWait
              cancel={cancelWaiting}
              reason={translate(
                'auto.components.chat.composer.ComposerAttachmentTray.621251ce75',
                'Waiting for attachments before sending…'
              )}
            />
          ) : null}
          <div className="min-w-0 px-1">
            <ComposerEditor
              ref={editor}
              initialValue={initialText.current}
              onChange={(value) => {
                dictatedDraft.current = null
                cancelWaiting()
                setText(draftTextOf(value))
                if (!submitting.current) {
                  onUnsentTextEdit?.()
                }
                setNotice(null)
              }}
              placeholder={placeholder}
              disabled={disabled}
              sideChatPill={fork?.supported === true}
              sendKey={sendKey}
              ime={ime}
              onSubmit={dictation.sendAfterDictation}
              onTrigger={trackTrigger}
              onKeyNav={navigate}
              {...(onDismissReply || (working && canStop)
                ? { onEscape: onDismissReply ?? stop }
                : {})}
              {...(cyclePermissionMode ? { onCycleMode: cyclePermissionMode } : {})}
              {...(chat && queue && lastQueued && queue.editCapable && !lastQueued.command
                ? { onUpInEmpty: () => void queue.edit(lastQueued.messageId) }
                : {})}
              onPaste={attachments.takePaste}
              onCompositionSettled={() => {
                // refused when another composition has begun, whose own end settles both
                if (syncFromStore()) {
                  attachments.flushPendingAttachments()
                }
              }}
              accessibleName="Message"
            />
          </div>
          {quarantined ? (
            <p role="status" className="px-1 text-xs text-status-warning">
              {quarantineReason}
            </p>
          ) : null}
          {notice ? (
            <p role="alert" className="px-1 text-xs text-destructive">
              {notice}
            </p>
          ) : null}
          <div
            className="@container/toolbar flex shrink-0 items-center gap-1"
            data-composer-toolbar=""
          >
            {workspace ? (
              <AttachButton disabled={disabled} onAttach={attachments.pickAttachments} />
            ) : null}
            {profileControls}
            {chat && interaction ? (
              <InteractionModeButton
                planning={planning}
                updateRequired={Boolean(interaction.description)}
                disabled={!interactionAvailable}
                onToggle={() => void pickInteractionMode(planning ? 'default' : 'plan')}
              />
            ) : null}
            {chat && debate ? <DebateButton disabled={disabled} onOpen={debate.open} /> : null}
            <span className="flex-1" />
            {dictation.button}
            {chat && working && canStop ? <StopButton onStop={stop} /> : null}
            <SendButton
              disabled={
                sendHeld ||
                waiting ||
                cancelHeldCommand !== undefined ||
                openingFork ||
                (!canSend && !dictation.isDictating)
              }
              pending={openingFork}
              title={
                quarantined
                  ? quarantineReason
                  : openingFork
                    ? translate('components.chat.fork.opening', 'Forking this chat…')
                    : working
                      ? translate('components.chat.composer.queueEnterTitle', 'Queue (Enter)')
                      : translate('components.chat.composer.sendEnterTitle', 'Send (Enter)')
              }
              onSend={() => dictation.sendAfterDictation('send')}
            />
          </div>
        </div>
      </div>
    </div>
  )
})
