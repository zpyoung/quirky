import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { nativeChatComposerDraftLeftAfterSend } from '@/components/native-chat/native-chat-composer-draft-comparison'
import type { NativeChatComposerDraft } from '@/components/native-chat/native-chat-composer-draft-storage'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/components/native-chat/native-chat-composer-draft-store'
import { subscribeToNativeChatDraftAppend } from '@/components/native-chat/native-chat-draft-cache'
import { appendReturnedDraftText } from '../../../../../shared/returned-draft-text'
import type { ComposerEditorHandle } from './editor/types'

/** A draft its agent took, and the text put back into it before that was known. */
export type AcceptedDraft = { sent: NativeChatComposerDraft; returned: readonly string[] }

/**
 * Shows draft changes made outside the editor. The store takes them at once, but a live composition
 * keeps the editor as it was, so each edit made meanwhile has them applied before it is saved.
 */
export function useComposerDraftSync({
  scope,
  editor,
  isComposing,
  subscribe
}: {
  scope: string
  editor: RefObject<ComposerEditorHandle | null>
  isComposing: () => boolean
  subscribe: (listener: () => void) => () => void
}) {
  const unshownReturns = useRef<string[]>([])
  const unshownRemoval = useRef<AcceptedDraft | null>(null)

  /** False while a live composition keeps the draft out of the editor. */
  const syncFromStore = useCallback((): boolean => {
    // the editor itself counts a composition as live only from its first change
    if (unshownRemoval.current && isComposing()) {
      return false
    }
    const shown = editor.current?.setValue(readNativeChatComposerDraft(scope).text) ?? false
    if (shown) {
      unshownReturns.current = []
      unshownRemoval.current = null
    }
    return shown
  }, [editor, isComposing, scope])
  // a queued-message edit or a reload changes the draft from outside the editor
  useEffect(() => subscribe(syncFromStore), [subscribe, syncFromStore])
  useEffect(
    () =>
      subscribeToNativeChatDraftAppend(scope, (returned) => {
        unshownReturns.current.push(returned)
        syncFromStore()
      }),
    [scope, syncFromStore]
  )

  /** The draft text for what the editor holds now. */
  const draftTextOf = useCallback((value: string): string => {
    const removal = unshownRemoval.current
    const left =
      removal &&
      nativeChatComposerDraftLeftAfterSend(
        { text: value, images: [] },
        removal.sent,
        removal.returned
      )
    return unshownReturns.current.reduce(appendReturnedDraftText, left ? left.text : value)
  }, [])

  const removeAcceptedDraft = useCallback(
    (accepted: AcceptedDraft) => {
      unshownRemoval.current = accepted
      const left = nativeChatComposerDraftLeftAfterSend(
        readNativeChatComposerDraft(scope),
        accepted.sent,
        accepted.returned
      )
      if (left) {
        updateNativeChatComposerDraft(scope, { ...left, document: undefined }, 'immediate')
      }
      syncFromStore()
    },
    [scope, syncFromStore]
  )

  /** False when the editor still differs from the draft, so its text must not be sent. */
  const showsDraft = useCallback(
    (): boolean =>
      (unshownReturns.current.length === 0 && unshownRemoval.current === null) || syncFromStore(),
    [syncFromStore]
  )

  return { syncFromStore, draftTextOf, removeAcceptedDraft, showsDraft }
}
