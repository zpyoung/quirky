import { translate } from '@/i18n/i18n'
import {
  matchPickerCommandArgument,
  nextCycledMode
} from '../../../../../shared/native-chat-picker-rules'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../shared/agent-chat-permission-mode'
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
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/components/native-chat/native-chat-composer-draft-store'
import { useAppStore } from '@/store'
import { dispatchDictationControl } from '@/components/dictation/dictation-control-events'
import {
  registerDictationComposerTarget,
  registerDictationInputOwner
} from '@/components/dictation/dictation-insertion-target'
import { useSendAfterDictation } from '@/components/dictation/use-dictation-queued-send'
import { dictationSeparators } from '../../../../../shared/speech/dictation/dictation-transcript-spacing'
import { AttachButton, DebateButton, DictationButton, SendButton, StopButton } from './controls'
import { ComposerEditor } from './editor/ComposerEditor'
import type { ComposerEditorHandle, NavKey, Trigger } from './editor/types'
import { useComposerDraftText } from './composer-draft'
import {
  parsePickerCommand,
  switchArgumentQuery,
  type ComposerCommand,
  type LocalCommandName,
  type PickerCommandName
} from './composer-commands'
import type { ComposerHandle, ComposerProps, ComposerSettings } from './composer-types'
import { ImageChip } from './ImageChip'
import { useFileSearch } from './Mentions'
import { QueuedList } from './QueuedList'
import { ModeChip } from './ModeChip'
import { ModelChip } from './ModelChip'
import { usePickerNotices } from './picker-notice'
import { skillMenuNotes } from './skill-menu-notes'
import { agentsMatchingMention } from './composer-agent-mentions'
import {
  agentMentionSuggestions,
  fileSuggestions,
  isPickable,
  pickableIndex,
  slashSuggestions,
  SuggestionList,
  switchArgumentSuggestions,
  type Suggestion
} from './SuggestionList'
import { useComposerAttachments } from './use-composer-attachments'
import { usePeerSuggestions } from './use-peer-suggestions'
import './composer.css'

const NO_COMMANDS: readonly ComposerCommand[] = []
const NO_WORKSPACE = { terminalTabId: '' } as const
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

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
    engineChoice,
    draftScopeKey,
    disabled = false,
    acceptsImages,
    commands = NO_COMMANDS,
    onRunCommand,
    planModeAvailable = false,
    harness,
    peers,
    debate,
    autoFocus = false,
    working = false,
    canStop = false,
    onStop,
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
  const composerRootRef = useRef<HTMLDivElement>(null)
  const editor = useRef<ComposerEditorHandle>(null)
  const { text, setText, subscribe } = useComposerDraftText(draftScopeKey)
  const dictationState = useAppStore((s) => s.dictationState)
  const voiceSettings = useAppStore((s) => s.settings?.voice)
  const [dictationPressed, setDictationPressed] = useState(false)
  const isDictating =
    dictationPressed ||
    dictationState === 'starting' ||
    dictationState === 'listening' ||
    dictationState === 'stopping'
  const showDictationButton = voiceSettings?.enabled === true || isDictating
  const dictationDisabled = !isDictating && (disabled || voiceSettings?.enabled !== true)
  const isDictationHoldMode = voiceSettings?.dictationMode === 'hold'
  const initialText = useRef(text)
  const [trigger, setTrigger] = useState<Trigger | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [notice, setNoticeText] = useState<string | null>(null)
  const [openChip, setOpenChip] = useState<'model' | 'mode' | null>(null)
  const [focusControl, setFocusControl] = useState<PickerCommandName | 'harness' | null>(null)
  const [focused, setFocused] = useState(false)
  const lastQuery = useRef('')
  const submitting = useRef(false)
  const setNotice = useCallback((next: string | null) => setNoticeText(next), [])
  const picks = usePickerNotices(chat ? settings : undefined)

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

  // a queued-message edit or a reload changes the draft from outside the editor
  const syncFromStore = useCallback(() => {
    editor.current?.setValue(readNativeChatComposerDraft(draftScopeKey).text)
  }, [draftScopeKey])
  useEffect(() => subscribe(syncFromStore), [subscribe, syncFromStore])

  useEffect(() => {
    const root = composerRootRef.current
    if (!root) {
      return
    }
    const unregisterTarget = registerDictationComposerTarget(root, (dictated) => {
      const currentEditor = editor.current
      if (currentEditor?.hasFocus()) {
        const value = currentEditor.getValue()
        const { from, to } = currentEditor.selection()
        const { leading, trailing } = dictationSeparators(
          value.slice(0, from),
          dictated,
          value.slice(to)
        )
        currentEditor.insertText(`${leading}${dictated}${trailing}`, { from, to })
        return true
      }
      const current = readNativeChatComposerDraft(draftScopeKey).text
      const { leading, trailing } = dictationSeparators(current, dictated, '')
      const next = `${current}${leading}${dictated}${trailing}`
      currentEditor?.setValue(next)
      updateNativeChatComposerDraft(draftScopeKey, { text: next }, 'immediate')
      return true
    })
    const unregisterOwner = registerDictationInputOwner(root, {
      focusInput: () => editor.current?.focus()
    })
    return () => {
      unregisterTarget()
      unregisterOwner()
    }
  }, [draftScopeKey])

  const toggleDictation = useCallback(() => {
    if (isDictating) {
      dispatchDictationControl('stop')
    } else if (!dictationDisabled) {
      editor.current?.focus()
      dispatchDictationControl('toggle')
    }
  }, [dictationDisabled, isDictating])

  const startHoldDictation = useCallback(() => {
    if (disabled || dictationDisabled || isDictating) {
      return
    }
    setDictationPressed(true)
    editor.current?.focus()
    dispatchDictationControl('start')
  }, [disabled, dictationDisabled, isDictating])

  const stopHoldDictation = useCallback(() => {
    setDictationPressed(false)
    dispatchDictationControl('stop')
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      focus: () => editor.current?.focus(),
      openHarnessPicker: () => {
        setFocusControl('harness')
        setOpenChip('model')
      }
    }),
    []
  )

  useEffect(() => {
    if (autoFocus) {
      editor.current?.focus()
    }
  }, [autoFocus])
  useEffect(() => {
    if (!autoFocus) {
      return
    }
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

  const cycleMode = useCallback(
    (target: ComposerSettings) => {
      const next = nextCycledMode(target.surface.getSnapshot(), planModeAvailable)
      if (next === null) {
        setNotice('Permission modes are not available right now.')
        return
      }
      void target.setOption(AGENT_CHAT_PERMISSION_MODE_OPTION_ID, next)
    },
    [planModeAvailable, setNotice]
  )

  const stop = useCallback(() => {
    if (working && canStop) {
      onStop?.()
    }
  }, [canStop, onStop, working])

  const openPicker = (command: PickerCommandName | 'harness') => {
    setFocusControl(command)
    setOpenChip(command === 'mode' ? 'mode' : 'model')
  }

  const changeChip = (chip: 'model' | 'mode', next: boolean) => {
    setOpenChip((current) => (next ? chip : current === chip ? null : current))
    if (!next) {
      setFocusControl(null)
      if (chip === 'model') {
        picks.clearModelNotice()
      } else {
        picks.clearModeNotice()
      }
    }
  }

  const runPickerCommand = (command: PickerCommandName, argument: string | null) => {
    if (!settings) {
      return
    }
    if (argument === null) {
      openPicker(command)
      return
    }
    const result = matchPickerCommandArgument(
      settings.surface.getSnapshot(),
      command,
      argument,
      planModeAvailable
    )
    if ('error' in result) {
      picks.reportMiss(command, result.error)
      openPicker(command)
    } else if (command === 'model') {
      void picks.pickModel(result.value)
    } else if (command === 'effort') {
      void picks.pickEffort(result.value)
    } else {
      void picks.pickMode(result.value)
    }
  }

  const submit = async (kind: 'send' | 'steer') => {
    if (disabled || quarantined || submitting.current) {
      return
    }
    const value = editor.current?.getValue() ?? ''
    const pickerCommand = chat && settings ? parsePickerCommand(value) : null
    if (pickerCommand) {
      const typed = readNativeChatComposerDraft(draftScopeKey)
      runPickerCommand(pickerCommand.command, pickerCommand.argument)
      setNotice(null)
      setTrigger(null)
      if (readNativeChatComposerDraft(draftScopeKey).text === typed.text) {
        updateNativeChatComposerDraft(draftScopeKey, { text: '' }, 'immediate')
      }
      return
    }
    const empty = value.trim() === '' && images.length === 0
    if (kind === 'steer' && empty && queue?.steerNewest()) {
      return
    }
    if (images.some((image) => image.pending)) {
      setNotice('Wait for the attachment to finish uploading.')
      return
    }
    const unavailable = images.find((image) => image.unavailableName !== undefined)
    if (unavailable) {
      setNotice(`Attach ${unavailable.unavailableName} again before sending.`)
      return
    }
    const attached = images.map(({ path, connectionId }) => ({
      path,
      previewUri: path,
      ...(connectionId ? { connectionId } : {})
    }))
    if (value.trim() === '' && attached.length === 0) {
      return
    }
    const submitted = readNativeChatComposerDraft(draftScopeKey)
    submitting.current = true
    try {
      const result = await (kind === 'steer' && chat
        ? onSubmit(value, attached, { intent: 'steer' })
        : onSubmit(value, attached))
      if (result !== false) {
        setNotice(null)
        setTrigger(null)
        clearNativeChatComposerDraftIfUnchanged(draftScopeKey, submitted)
      }
    } catch (error) {
      setNotice(`Could not send: ${messageOf(error)}`)
    } finally {
      submitting.current = false
    }
  }

  const sendAfterDictation = useSendAfterDictation<'send' | 'steer'>(composerRootRef, (intent) => {
    void submit(intent ?? 'send')
  })

  const localCommands = useMemo(() => {
    const available = new Set<LocalCommandName>()
    if (chat && settings) {
      available.add('model').add('effort').add('mode')
    }
    if (chat && working && canStop && onStop) {
      available.add('stop')
    }
    if (chat && harness) {
      available.add('switch')
    }
    return available
  }, [canStop, chat, harness, onStop, settings, working])
  const slashCommands = useMemo(
    () => commands.filter((command) => command.kind !== 'host' || onRunCommand !== undefined),
    [commands, onRunCommand]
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
            ? agentMentionSuggestions(agentsMatchingMention(mentions.agents, trigger.query))
            : []),
          ...peerItems
        ]
      : trigger.kind === '@'
        ? workspace
          ? fileSuggestions(search.items)
          : []
        : (switchArgumentSuggestions(trigger.query, harness) ??
          slashSuggestions(slashCommands, trigger.query, localCommands))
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

  const dropTrigger = () => {
    if (!trigger) {
      return
    }
    const value = editor.current?.getValue() ?? text
    replaceText(value.slice(0, trigger.from) + value.slice(trigger.to))
    setTrigger(null)
  }

  const choose = (item: Suggestion) => {
    if (item.source === 'note' || !isPickable(item)) {
      return
    }
    if (item.source === 'peer') {
      if (item.insert === 'pill') {
        editor.current?.insertPill({ kind: 'peer', token: item.token })
      } else if (trigger) {
        editor.current?.insertText(`@@${item.token}`, { from: trigger.from, to: trigger.to })
      }
      return
    }
    if (item.source === 'file') {
      editor.current?.insertPill({ kind: 'file', path: item.path })
      return
    }
    if (item.source === 'mention') {
      editor.current?.insertPill({ kind: 'agent', handle: item.handle })
      return
    }
    if (item.source === 'agent') {
      editor.current?.insertPill({ kind: 'command', name: item.name })
      return
    }
    if (item.source === 'skill') {
      editor.current?.insertPill({ kind: 'skill', name: item.name, path: item.path })
      return
    }
    if (item.source === 'host' && item.command.insertText !== undefined) {
      if (trigger) {
        const value = editor.current?.getValue() ?? text
        replaceText(
          value.slice(0, trigger.from) + item.command.insertText + value.slice(trigger.to)
        )
        setTrigger(null)
      }
      editor.current?.focus()
      return
    }
    dropTrigger()
    if (item.source === 'switch') {
      harness?.switchTo(item.agent)
    } else if (item.source === 'host') {
      onRunCommand?.(item.command)
    } else if (item.command === 'switch') {
      openPicker('harness')
    } else if (item.command === 'stop') {
      stop()
    } else {
      runPickerCommand(item.command, null)
    }
    editor.current?.focus()
  }

  const navigate = (key: NavKey): boolean => {
    if (!listOpen) {
      return false
    }
    if (key === 'escape') {
      setDismissed(listKey)
      return true
    }
    if (!items.some(isPickable)) {
      return false
    }
    if (key === 'up' || key === 'down') {
      const step = key === 'down' ? 1 : -1
      setActive(pickableIndex(items, (activeRow + step + items.length) % items.length, step))
      return true
    }
    const picked = items[activeRow]
    if (picked && isPickable(picked)) {
      choose(picked)
    }
    return true
  }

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
            label={
              trigger?.kind === '@@'
                ? mentions
                  ? translate('components.chat.composer.suggestionsAgents', 'Agents')
                  : translate('components.chat.composer.suggestionsPeers', 'Peers')
                : trigger?.kind === '@'
                  ? translate('components.chat.composer.suggestionsFiles', 'Files')
                  : translate('components.chat.composer.suggestionsCommands', 'Commands')
            }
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
          ref={composerRootRef}
          className={cn(
            'flex min-w-0 flex-col gap-1.5 border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs',
            attached ? 'rounded-b-xl rounded-t-none' : 'rounded-xl',
            (focused || working) && 'border-ring'
          )}
          data-composer-mode={mode}
          onFocusCapture={() => setFocused(true)}
          onBlurCapture={() => setFocused(false)}
        >
          {imagesOn && images.length > 0 ? (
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
          <div className="min-w-0 px-1">
            <ComposerEditor
              ref={editor}
              initialValue={initialText.current}
              onChange={(value) => {
                setText(value)
                setNotice(null)
              }}
              placeholder={placeholder}
              disabled={disabled}
              sendKey={sendKey}
              ime={ime}
              onSubmit={(kind) => sendAfterDictation(kind)}
              onTrigger={trackTrigger}
              onKeyNav={navigate}
              {...(working && canStop ? { onEscape: stop } : {})}
              {...(chat && settings ? { onCycleMode: () => cycleMode(settings) } : {})}
              {...(chat && queue && lastQueued && queue.editCapable && !lastQueued.command
                ? { onUpInEmpty: () => void queue.edit(lastQueued.messageId) }
                : {})}
              onPaste={attachments.takePaste}
              onCompositionSettled={() => {
                attachments.flushPendingAttachments()
                syncFromStore()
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
            {chat && settings ? (
              <>
                <ModelChip
                  settings={settings}
                  {...(engineChoice ? { engineChoice } : {})}
                  {...(harness ? { harness } : {})}
                  open={openChip === 'model'}
                  onOpenChange={(next) => changeChip('model', next)}
                  focusControl={focusControl === 'mode' ? null : focusControl}
                  notice={picks.modelNotice}
                  onPickModel={(value) => void picks.pickModel(value)}
                  onPickEffort={(value) => void picks.pickEffort(value)}
                />
                <ModeChip
                  settings={settings}
                  planModeAvailable={planModeAvailable}
                  open={openChip === 'mode'}
                  onOpenChange={(next) => changeChip('mode', next)}
                  focusMode={focusControl === 'mode'}
                  notice={picks.modeNotice}
                  onPickMode={(value) => void picks.pickMode(value)}
                />
              </>
            ) : null}
            {chat && debate ? <DebateButton disabled={disabled} onOpen={debate.open} /> : null}
            <span className="flex-1" />
            {showDictationButton ? (
              <DictationButton
                disabled={dictationDisabled}
                isDictating={isDictating}
                isHoldMode={isDictationHoldMode}
                onToggle={toggleDictation}
                onHoldStart={startHoldDictation}
                onHoldEnd={stopHoldDictation}
              />
            ) : null}
            {chat && working && canStop ? <StopButton onStop={stop} /> : null}
            <SendButton
              disabled={sendHeld || (!canSend && !isDictating)}
              title={
                quarantined
                  ? quarantineReason
                  : working
                    ? translate('components.chat.composer.queueEnterTitle', 'Queue (Enter)')
                    : translate('components.chat.composer.sendEnterTitle', 'Send (Enter)')
              }
              onSend={() => sendAfterDictation('send')}
            />
          </div>
        </div>
      </div>
    </div>
  )
})
