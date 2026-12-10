import { useMemo, useState, type RefObject } from 'react'
import { translate } from '@/i18n/i18n'
import { parseChatForkCommand } from '../../../../../shared/agent-session-fork-command'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft
} from '@/components/native-chat/native-chat-composer-draft-store'
import type { ChatForkActions } from '../session/use-chat-fork'
import type { ComposerCommand } from './composer-commands'
import type { ComposerEditorHandle } from './editor/types'
import { parsePills } from './editor/pills'
import { withForkCommandRows } from './fork-command-rows'

export function useComposerForkCommand({
  fork,
  commands,
  working,
  hasImages,
  editor,
  scopeKey,
  dismissPicker,
  setNotice
}: {
  fork: ChatForkActions | undefined
  commands: readonly ComposerCommand[]
  working: boolean
  hasImages: boolean
  editor: RefObject<ComposerEditorHandle | null>
  scopeKey: string
  dismissPicker: () => void
  setNotice: (message: string | null) => void
}) {
  const [openingDraft, setOpeningDraft] = useState<string | null>(null)
  const rows = useMemo(
    () => (fork ? withForkCommandRows(commands, fork, working) : commands),
    [commands, fork, working]
  )
  const submit = (value: string): Promise<void> | null => {
    const command =
      fork && !editor.current?.leadingSkillPicked() ? parseChatForkCommand(value) : null
    if (
      !fork ||
      !command ||
      !rows.some(
        (row) => row.forkCommand && row.name === (command.kind === 'fork' ? 'fork' : command.name)
      )
    ) {
      return null
    }
    if (fork.pending) {
      setNotice(translate('components.chat.fork.opening', 'Forking this chat…'))
      return Promise.resolve()
    }
    if (
      hasImages ||
      (command.kind === 'side' &&
        parsePills(`${command.question} `).some(
          ({ pill }) =>
            pill.kind === 'file' ||
            pill.kind === 'peer' ||
            pill.kind === 'agent' ||
            pill.kind === 'visual'
        ))
    ) {
      setNotice(
        translate(
          'components.chat.fork.textOnly',
          'Fork commands take text only. Remove attachments and references before sending.'
        )
      )
      return Promise.resolve()
    }
    if (command.kind === 'fork' && command.extra) {
      setNotice(
        translate(
          'components.chat.fork.noArguments',
          'Send /fork on its own, or use /btw to ask a side question.'
        )
      )
      return Promise.resolve()
    }
    const submitted = readNativeChatComposerDraft(scopeKey)
    dismissPicker()
    setNotice(null)
    setOpeningDraft(value)
    return fork
      .run(command.kind === 'side' ? { sideQuestion: command.question } : {}, setNotice, value)
      .then((accepted) => {
        if (accepted) {
          clearNativeChatComposerDraftIfUnchanged(scopeKey, submitted)
        }
      })
      .finally(() => setOpeningDraft(null))
  }
  return { rows, openingDraft: fork?.openingDraft ?? openingDraft, submit }
}
