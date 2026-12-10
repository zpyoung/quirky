import { useContext, useLayoutEffect, useRef } from 'react'
import { createUuidV4 } from '../../../../../shared/uuid-v4'
import { structuredChatPromptFits } from '../../../../../shared/rpc-contract/structured-agent-session-message-params'
import { chatImageNoteOffset } from '../chat-image-marks'
import {
  ChatMediaGalleryContext,
  type ChatAnnotationDestination
} from '../chat-media-gallery-context'
import { nativeChatAttachmentOwnerUnchanged } from '../../native-chat/native-chat-resolved-path-ownership'
import { nativeChatPendingAttachmentSnapshot } from '../../native-chat/native-chat-pending-attachment-cache'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../native-chat/native-chat-composer-draft-store'
import type { NativeChatAttachmentOwner } from '../../native-chat/native-chat-attachment-upload'
import { saveGeneratedChatAttachment } from './chat-generated-attachment'

export function useChatAnnotationDestination(args: {
  scope: string
  enabled: boolean
  resolveOwner: () => NativeChatAttachmentOwner
  reserve: (name: string, serverOwned?: boolean) => string | null
  drop: (id: string) => boolean
}): void {
  const gallery = useContext(ChatMediaGalleryContext)
  const { scope, enabled } = args
  const live = useRef(args)
  useLayoutEffect(() => {
    live.current = args
  })
  useLayoutEffect(() => {
    if (!gallery || !enabled) {
      return
    }
    let active = true
    const owner = live.current.resolveOwner()
    if (owner.kind !== 'local' && owner.kind !== 'runtime-session') {
      return
    }
    const valid = () =>
      active &&
      live.current.enabled &&
      live.current.scope === scope &&
      nativeChatAttachmentOwnerUnchanged(owner, live.current.resolveOwner())
    const destination: ChatAnnotationDestination = {
      getOffset: () => chatImageNoteOffset(readNativeChatComposerDraft(scope).text),
      async add({ name, pngBase64, notes, replaceId }) {
        const canAdd = () => {
          if (!valid()) {
            throw new Error('The original chat draft is no longer available.')
          }
          const draft = readNativeChatComposerDraft(scope)
          if (/^\s*\/\w/.test(draft.text)) {
            throw new Error('Send or remove the command before adding image notes.')
          }
          if (replaceId && !draft.images.some(({ id }) => id === replaceId)) {
            throw new Error('The original image is no longer in this draft.')
          }
          return draft
        }
        const before = canAdd()
        const offset = chatImageNoteOffset(before.text)
        if (nativeChatPendingAttachmentSnapshot(scope).some((entry) => entry.pending)) {
          throw new Error('Finish or remove the pending attachment before adding image notes.')
        }
        const chip = live.current.reserve(name, owner.kind === 'runtime-session')
        if (!chip) {
          throw new Error('This chat cannot take image notes right now.')
        }
        const drop = live.current.drop
        try {
          const path = await saveGeneratedChatAttachment(
            owner,
            { kind: 'marks', name, pngBase64 },
            () =>
              valid() && nativeChatPendingAttachmentSnapshot(scope).some(({ id }) => id === chip)
          )
          const draft = canAdd()
          if (!nativeChatPendingAttachmentSnapshot(scope).some(({ id }) => id === chip)) {
            throw new Error('The marked copy was removed from the draft.')
          }
          if (chatImageNoteOffset(draft.text) !== offset) {
            throw new Error('The draft’s image notes changed. Try adding these marks again.')
          }
          const image = { id: createUuidV4(), path }
          const images = replaceId
            ? draft.images.map((item) => (item.id === replaceId ? image : item))
            : [...draft.images, image]
          const text = `${draft.text}${draft.text.trim() ? '\n\n' : ''}${notes}`
          if (
            !structuredChatPromptFits([
              { type: 'text', text },
              ...images.map((item) => ({ type: 'image-ref', path: item.path }))
            ])
          ) {
            throw new Error('The notes would make this message too large.')
          }
          // The notes and marked copy become part of the same saved draft in one update.
          updateNativeChatComposerDraft(scope, { text, images, document: undefined }, 'immediate')
        } finally {
          drop(chip)
        }
      }
    }
    const unregister = gallery.registerDestination(destination)
    return () => {
      active = false
      unregister()
    }
  }, [enabled, gallery, scope])
}
