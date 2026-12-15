import { createUuidV4 } from '../../../../../shared/uuid-v4'
import { formatNativeChatFileReference } from '../../../../../shared/agent-image-paste'
import {
  CHAT_LONG_PASTE_BYTES,
  CHAT_PASTED_TEXT_MAX_BYTES
} from '../../../../../shared/native-chat-file-attachments'
import { structuredChatPromptFits } from '../../../../../shared/rpc-contract/structured-agent-session-message-params'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../native-chat/native-chat-composer-draft-store'
import { nativeChatPendingAttachmentSnapshot } from '../../native-chat/native-chat-pending-attachment-cache'
import { measureUtf8ByteLength } from '../../../../../shared/utf8-byte-limits'
import {
  finishChatPasteSaving,
  isChatPasteSaving,
  markChatPasteSaving
} from '../../native-chat/chat-long-paste-saving'
import type { NativeChatAttachmentOwner } from '../../native-chat/native-chat-attachment-upload'
import type { ComposerEditorHandle } from './editor/types'
import { saveGeneratedChatAttachment } from './chat-generated-attachment'

const PENDING_PASTE = /@quirky-paste-[a-f0-9-]{36}\/Pasted-text…/g

export function lostChatPaste(text: string): boolean {
  return Array.from(text.matchAll(PENDING_PASTE)).some(([token]) => !isChatPasteSaving(token))
}

export function takeLongChatPaste(args: {
  text: string
  editor: ComposerEditorHandle
  scopeKey: string
  imagePaths: readonly string[]
  owner: NativeChatAttachmentOwner
  ownerCurrent: () => boolean
  reserve: () => string | null
  drop: (id: string) => boolean
  notice: (text: string) => void
}): boolean {
  const { text, editor, scopeKey, owner } = args
  if (text === '') {
    return false
  }
  const size = measureUtf8ByteLength(text, {
    stopAfterBytes: CHAT_PASTED_TEXT_MAX_BYTES
  }).byteLength
  const { from, to } = editor.selection()
  const before = editor.getValue()
  const inline = before.slice(0, from) + text + before.slice(to)
  const fits = (value: string) =>
    structuredChatPromptFits([
      { type: 'text', text: value.trimEnd() },
      ...args.imagePaths.map((path) => ({ type: 'image-ref', path }))
    ])
  if (size < CHAT_LONG_PASTE_BYTES && fits(inline)) {
    return false
  }
  if (size > CHAT_PASTED_TEXT_MAX_BYTES) {
    args.notice('Paste is too large (8 MiB limit). Save it as a file and attach it.')
    return true
  }
  if (owner.kind === 'not-ready' || owner.kind === 'remote') {
    if (fits(inline)) {
      return false
    }
    args.notice('This chat cannot save the paste. Save it as a file or paste less text.')
    return true
  }
  const chip = args.reserve()
  if (!chip) {
    return true
  }
  const token = `@quirky-paste-${createUuidV4()}/Pasted-text…`
  markChatPasteSaving(token)
  const prefix = from > 0 && !/\s/.test(before.charAt(from - 1)) ? ' ' : ''
  editor.insertPill({ kind: 'file', path: token.slice(1) }, { from, to })
  if (prefix) {
    editor.insertText(prefix, { from, to: from })
  }
  const pending = () => nativeChatPendingAttachmentSnapshot(scopeKey).some(({ id }) => id === chip)
  const current = () =>
    args.ownerCurrent() && pending() && readNativeChatComposerDraft(scopeKey).text.includes(token)
  const replace = (value: string): void => {
    const draft = readNativeChatComposerDraft(scopeKey)
    const at = draft.text.indexOf(token)
    if (at === -1) {
      return
    }
    const end = at + token.length
    const tail = draft.text.charAt(end) === ' ' ? end + 1 : end
    const start = prefix && draft.text.charAt(at - 1) === ' ' ? at - 1 : at
    updateNativeChatComposerDraft(
      scopeKey,
      {
        text: draft.text.slice(0, start) + value + draft.text.slice(tail),
        document: undefined
      },
      'immediate'
    )
  }
  void saveGeneratedChatAttachment(owner, { kind: 'paste', text }, current)
    .then(
      (path) => {
        if (current()) {
          replace(`${prefix}${formatNativeChatFileReference(path)} `)
        } else {
          replace(pending() ? text : before.slice(from, to))
        }
      },
      (error: unknown) => {
        replace(pending() ? text : before.slice(from, to))
        if (pending() && args.ownerCurrent()) {
          const reason = error instanceof Error ? error.message : 'Could not save the file.'
          args.notice(`Paste kept as text. ${reason}`)
        }
      }
    )
    .finally(() => {
      finishChatPasteSaving(token)
      args.drop(chip)
    })
  return true
}
