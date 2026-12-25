import { useRef, useSyncExternalStore, type RefObject } from 'react'
import { translate } from '@/i18n/i18n'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/components/native-chat/native-chat-composer-draft-store'
import {
  AGENT_SESSION_INTERACTION_MODE_OPTION_ID,
  type AgentSessionInteractionMode
} from '../../../../../shared/agent-session-interaction-mode'
import {
  loneConversationCommand,
  parsePickerCommand,
  type ComposerCommand,
  type PickerCommandName
} from './composer-commands'
import { skillPicksIn } from './composer-skill-picks'
import type { ComposerProps } from './composer-types'
import type { ComposerEditorHandle } from './editor/types'
import type { ComposerImage } from './use-composer-attachments'
import type { AcceptedDraft } from './use-composer-draft-sync'
import { useComposerSubmission } from './use-composer-submission'
import type { NativeChatAttachmentOwner } from '../../native-chat/native-chat-attachment-upload'

const noSettingsSubscription = () => () => {}
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

type ComposerSendInput = {
  chat: boolean
  settings: ComposerProps['settings']
  disabled: boolean
  quarantined: boolean
  editor: RefObject<ComposerEditorHandle | null>
  images: readonly ComposerImage[]
  commands: readonly ComposerCommand[]
  workspace: ComposerProps['workspace']
  draftScopeKey: string
  queue: ComposerProps['queue']
  submitFork: (value: string) => Promise<void> | null
  runPickerCommand: (command: PickerCommandName, argument: string | null) => void
  onRunCommand: ComposerProps['onRunCommand']
  setTrigger: (value: null) => void
  setNotice: (notice: string | null) => void
  onSubmit: ComposerProps['onSubmit']
  notice: string | null
  resolveOwner: () => NativeChatAttachmentOwner
  isComposing: () => boolean
  showsDraft: () => boolean
  removeAcceptedDraft: (accepted: AcceptedDraft) => void
}

export function useComposerSend({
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
  submitFork,
  runPickerCommand,
  onRunCommand,
  setTrigger,
  setNotice,
  onSubmit,
  notice,
  resolveOwner,
  isComposing,
  showsDraft,
  removeAcceptedDraft
}: ComposerSendInput) {
  const submitting = useRef(false)
  const interaction = useSyncExternalStore(
    settings?.surface.subscribe ?? noSettingsSubscription,
    () =>
      settings?.surface
        .getSnapshot()
        .find((option) => option.id === AGENT_SESSION_INTERACTION_MODE_OPTION_ID)
  )
  const planning = interaction?.kind.type === 'select' && interaction.kind.currentValue === 'plan'
  const interactionAvailable = chat && interaction?.settable === true && !disabled && !quarantined
  const pickInteractionMode = async (value: AgentSessionInteractionMode): Promise<boolean> => {
    if (!interactionAvailable || !settings) {
      setNotice(
        interaction?.description
          ? translate(
              'components.chat.composer.interactionModeUpdateHost',
              'Update the host to change Build or Plan mode.'
            )
          : translate(
              'components.chat.composer.interactionModeUnavailable',
              'Build and Plan mode cannot be changed right now.'
            )
      )
      return false
    }
    try {
      const accepted =
        (value === 'plan') === planning ||
        (await settings.setOption(AGENT_SESSION_INTERACTION_MODE_OPTION_ID, value))
      if (accepted) {
        setNotice(null)
      }
      return accepted
    } catch (error) {
      setNotice(messageOf(error))
      return false
    }
  }

  const submission = useComposerSubmission({
    chat,
    disabled: disabled || quarantined,
    editor,
    images,
    scope: draftScopeKey,
    notice,
    resolveOwner,
    isComposing,
    showsDraft,
    removeAcceptedDraft,
    onSubmit,
    submitting,
    submitFork,
    steerFirst: queue?.steerFirst,
    setNotice,
    clearTrigger: () => setTrigger(null),
    runLocal(value) {
      const exact = value.trimEnd()
      const interactionCommand =
        exact === '/plan'
          ? 'plan'
          : exact === '/default' && workspace?.agent === 'codex'
            ? 'default'
            : null
      if (
        chat &&
        interaction &&
        interactionCommand &&
        images.length === 0 &&
        skillPicksIn(value, commands).length === 0
      ) {
        const typed = readNativeChatComposerDraft(draftScopeKey)
        submitting.current = true
        return pickInteractionMode(interactionCommand)
          .then((accepted) => {
            if (accepted) {
              clearNativeChatComposerDraftIfUnchanged(draftScopeKey, typed)
              setTrigger(null)
            }
          })
          .finally(() => {
            submitting.current = false
          })
      }
      const conversationCommand =
        chat && onRunCommand && images.length === 0
          ? loneConversationCommand(value, commands, workspace?.agent)
          : undefined
      if (conversationCommand) {
        // Cleared first: a /clear hands the draft to the chat that replaces this one.
        updateNativeChatComposerDraft(draftScopeKey, { text: '' }, 'immediate')
        setNotice(null)
        setTrigger(null)
        onRunCommand?.(conversationCommand)
        return true
      }
      const pickerCommand = chat && settings ? parsePickerCommand(value) : null
      if (!pickerCommand) {
        return false
      }
      const typed = readNativeChatComposerDraft(draftScopeKey)
      runPickerCommand(pickerCommand.command, pickerCommand.argument)
      setNotice(null)
      setTrigger(null)
      if (readNativeChatComposerDraft(draftScopeKey).text === typed.text) {
        updateNativeChatComposerDraft(draftScopeKey, { text: '' }, 'immediate')
      }
      return true
    }
  })
  return {
    interaction,
    interactionAvailable,
    planning,
    pickInteractionMode,
    ...submission,
    submitting
  }
}
