import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import {
  CHAT_MESSAGE_TOO_LARGE,
  structuredChatPromptFits
} from '../../../../../shared/rpc-contract/structured-agent-session-message-params'
import { nativeChatComposerDraftLeftAfterSend } from '../../native-chat/native-chat-composer-draft-comparison'
import type { NativeChatComposerDraft } from '../../native-chat/native-chat-composer-draft-storage'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../native-chat/native-chat-composer-draft-store'
import { isNativeChatImageAttachmentPath } from '../../native-chat/native-chat-image-paste'
import { nativeChatAttachmentOwnerUnchanged } from '../../native-chat/native-chat-resolved-path-ownership'
import type { NativeChatAttachmentOwner } from '../../native-chat/native-chat-attachment-upload'
import type { ComposerEditorHandle, SubmitKind } from './editor/types'
import type { ComposerSubmit } from './composer-types'
import type { ComposerImage } from './use-composer-attachments'
import { lostChatPaste } from './chat-long-paste'

type HeldSend = {
  kind: SubmitKind
  imageIds: string[]
  allIds: string[]
  owner: NativeChatAttachmentOwner
}

export function useComposerSubmission({
  chat,
  disabled,
  scope,
  editor,
  images,
  resolveOwner,
  notice,
  setNotice,
  isComposing,
  onSubmit,
  submitting,
  submitFork,
  runLocal,
  steerFirst,
  clearTrigger
}: {
  chat: boolean
  disabled: boolean
  scope: string
  editor: RefObject<ComposerEditorHandle | null>
  images: readonly ComposerImage[]
  resolveOwner: () => NativeChatAttachmentOwner
  notice: string | null
  setNotice: (value: string | null) => void
  isComposing: () => boolean
  onSubmit: ComposerSubmit
  submitting: RefObject<boolean>
  submitFork: (value: string) => Promise<void> | null
  runLocal: (value: string) => boolean | Promise<void>
  steerFirst?: () => boolean
  clearTrigger: () => void
}) {
  const [held, setHeld] = useState<HeldSend | null>(null)
  const accepted = useRef<NativeChatComposerDraft | null>(null)
  const removeAcceptedDraft = useCallback(() => {
    const sent = accepted.current
    // Why: a live composition's next edit would write the sent text back into the draft.
    if (!sent || (editor.current && isComposing())) {
      return
    }
    accepted.current = null
    const left = nativeChatComposerDraftLeftAfterSend(readNativeChatComposerDraft(scope), sent)
    if (left) {
      updateNativeChatComposerDraft(scope, { ...left, document: undefined }, 'immediate')
    }
  }, [editor, isComposing, scope])
  const submit = useCallback(
    async (kind: SubmitKind, afterUpload = false) => {
      if (disabled || (held && !afterUpload)) {
        return
      }
      removeAcceptedDraft()
      const value = editor.current?.getValue() ?? ''
      const fork = submitFork(value)
      if (fork) {
        return fork
      }
      if (submitting.current) {
        return
      }
      const local = runLocal(value)
      if (local) {
        return local === true ? undefined : local
      }
      if (kind === 'steer' && value.trim() === '' && images.length === 0 && steerFirst?.()) {
        return
      }
      if (lostChatPaste(value)) {
        setNotice('A paste was not saved. Remove its pill and paste the text again.')
        return
      }
      if (images.some((image) => image.uploadFailure)) {
        setNotice('Retry or remove the failed attachment before sending.')
        return
      }
      if (images.some((image) => image.pending)) {
        if (!afterUpload && chat && !/^\s*\/\w/.test(value)) {
          setNotice(null)
          setHeld({
            kind,
            owner: resolveOwner(),
            imageIds: images
              .filter(
                (image) =>
                  !image.pending ||
                  !image.pendingName ||
                  isNativeChatImageAttachmentPath(image.pendingName)
              )
              .map(({ id }) => id),
            allIds: images.map(({ id }) => id)
          })
        } else {
          setNotice('Wait for the attachment to finish uploading.')
        }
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
      if (
        chat &&
        !structuredChatPromptFits([
          ...(value.trim() ? [{ type: 'text', text: value.trimEnd() }] : []),
          ...attached.map(({ path }) => ({ type: 'image-ref', path }))
        ])
      ) {
        setNotice(CHAT_MESSAGE_TOO_LARGE)
        return
      }
      const submitted = readNativeChatComposerDraft(scope)
      submitting.current = true
      try {
        const sent = await (kind === 'steer' && chat
          ? onSubmit(value, attached, { intent: 'steer' })
          : onSubmit(value, attached))
        if (sent !== false) {
          setNotice(null)
          clearTrigger()
          accepted.current = submitted
          removeAcceptedDraft()
        }
      } catch (error) {
        setNotice(`Could not send: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        submitting.current = false
      }
    },
    [
      chat,
      clearTrigger,
      disabled,
      editor,
      held,
      images,
      onSubmit,
      removeAcceptedDraft,
      resolveOwner,
      runLocal,
      scope,
      setNotice,
      steerFirst,
      submitFork,
      submitting
    ]
  )
  useEffect(() => {
    if (!held) {
      return
    }
    if (
      disabled ||
      notice ||
      isComposing() ||
      !nativeChatAttachmentOwnerUnchanged(held.owner, resolveOwner()) ||
      images.some((image) => image.uploadFailure || !held.allIds.includes(image.id))
    ) {
      setHeld(null)
      return
    }
    if (images.some((image) => image.pending)) {
      return
    }
    setHeld(null)
    if (held.imageIds.every((id) => images.some((image) => image.id === id))) {
      void submit(held.kind, true)
    }
  }, [disabled, held, images, isComposing, notice, resolveOwner, submit])
  return {
    submit,
    removeAcceptedDraft,
    waiting: held !== null,
    cancelWaiting: () => setHeld(null)
  }
}
