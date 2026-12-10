import type { RefObject } from 'react'
import { isSideChatCommand } from '../../../../../shared/agent-session-fork-command'
import type { AgentSessionInteractionMode } from '../../../../../shared/agent-session-interaction-mode'
import { readNativeChatComposerDraft } from '@/components/native-chat/native-chat-composer-draft-store'
import type { ComposerCommand, PickerCommandName } from './composer-commands'
import type { ComposerHarnessSwitch } from './composer-types'
import type { ComposerEditorHandle, NavKey, Trigger } from './editor/types'
import { isPickable, pickableIndex, type Suggestion } from './SuggestionList'

export function composerSuggestionActions({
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
}: {
  editor: RefObject<ComposerEditorHandle | null>
  text: string
  trigger: Trigger | null
  replaceText: (text: string) => void
  setTrigger: (trigger: null) => void
  submit: (kind: 'send') => Promise<void>
  harness: ComposerHarnessSwitch | undefined
  onRunCommand: ((command: ComposerCommand) => void) | undefined
  openPicker: (picker: 'harness') => void
  stop: () => void
  runPickerCommand: (command: PickerCommandName, argument: null) => void
  draftScopeKey: string
  pickInteractionMode: (mode: AgentSessionInteractionMode) => Promise<boolean>
  items: readonly Suggestion[]
  activeRow: number
  listKey: string | null
  listOpen: boolean
  setDismissed: (key: string | null) => void
  setActive: (index: number) => void
}) {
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
    if (item.source === 'host' && item.command.forkCommand && trigger) {
      if (isSideChatCommand(item.command.name)) {
        editor.current?.insertPill({ kind: 'side-chat', name: item.command.name })
      } else {
        const value = editor.current?.getValue() ?? text
        const rest = value.slice(trigger.to)
        replaceText(`${value.slice(0, trigger.from)}/fork${rest}`)
        if (rest.trim() === '') {
          void submit('send')
        }
      }
      setTrigger(null)
      editor.current?.focus()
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
    if (item.source === 'local') {
      const { command } = item
      if (command === 'plan' || command === 'default') {
        const typed = readNativeChatComposerDraft(draftScopeKey)
        void pickInteractionMode(command).then((accepted) => {
          if (accepted && readNativeChatComposerDraft(draftScopeKey).text === typed.text) {
            dropTrigger()
          }
        })
      } else {
        dropTrigger()
        if (command === 'switch') {
          openPicker('harness')
        } else if (command === 'stop') {
          stop()
        } else {
          runPickerCommand(command, null)
        }
      }
    } else {
      dropTrigger()
      if (item.source === 'switch') {
        harness?.switchTo(item.agent)
      } else {
        onRunCommand?.(item.command)
      }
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
    if (
      key === 'enter' &&
      picked?.source === 'host' &&
      picked.command.forkCommand &&
      trigger?.kind === '/' &&
      trigger.query.toLowerCase() === picked.command.name
    ) {
      return false
    }
    if (picked && isPickable(picked)) {
      choose(picked)
    }
    return true
  }
  return { choose, navigate }
}
