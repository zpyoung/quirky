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
  parsePickerCommand,
  type ComposerCommand,
  type PickerCommandName
} from './composer-commands'
import { skillPicksIn } from './composer-skill-picks'
import type { ComposerProps } from './composer-types'
import type { ComposerEditorHandle } from './editor/types'
import type { ComposerImage } from './use-composer-attachments'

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
  setTrigger: (value: null) => void
  setNotice: (notice: string | null) => void
  onSubmit: ComposerProps['onSubmit']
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
  setTrigger,
  setNotice,
  onSubmit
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

  const submit = async (kind: 'send' | 'steer') => {
    if (disabled || quarantined) {
      return
    }
    const value = editor.current?.getValue() ?? ''
    const forkSubmit = submitFork(value)
    if (forkSubmit) {
      return forkSubmit
    }
    if (submitting.current) {
      return
    }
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
      try {
        if (await pickInteractionMode(interactionCommand)) {
          clearNativeChatComposerDraftIfUnchanged(draftScopeKey, typed)
          setTrigger(null)
        }
      } finally {
        submitting.current = false
      }
      return
    }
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
    if (kind === 'steer' && empty && queue?.steerFirst()) {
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
  return { interaction, interactionAvailable, planning, pickInteractionMode, submit, submitting }
}
