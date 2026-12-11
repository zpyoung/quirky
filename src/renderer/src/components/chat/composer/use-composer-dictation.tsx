import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useAppStore } from '@/store'
import { dispatchDictationControl } from '@/components/dictation/dictation-control-events'
import {
  registerDictationComposerTarget,
  registerDictationInputOwner
} from '@/components/dictation/dictation-insertion-target'
import { useSendAfterDictation } from '@/components/dictation/use-dictation-queued-send'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/components/native-chat/native-chat-composer-draft-store'
import { dictationSeparators } from '../../../../../shared/speech/dictation/dictation-transcript-spacing'
import { DictationButton } from './controls'
import type { ComposerEditorHandle } from './editor/types'

type SendIntent = 'send' | 'steer'

export type ComposerDictation = {
  /** Attach to the composer's frame: dictation inserts into the composer that owns focus inside it. */
  rootRef: RefObject<HTMLDivElement | null>
  isDictating: boolean
  /** Sends now, or once words still on their way from the speech model have landed in the draft. */
  sendAfterDictation: (intent?: SendIntent) => void
  /** The mic button, or null while voice is off and nothing is being dictated. */
  button: ReactNode
}

/**
 * Dictation for the chat composer: registers the composer as an insertion target, owns the mic
 * button's toggle and hold gestures, and holds a send until dictated words land.
 */
export function useComposerDictation({
  editor,
  draftScopeKey,
  disabled,
  onInserted,
  submit
}: {
  editor: RefObject<ComposerEditorHandle | null>
  draftScopeKey: string
  disabled: boolean
  onInserted?: (text: string) => void
  submit: (intent: SendIntent) => void
}): ComposerDictation {
  const rootRef = useRef<HTMLDivElement>(null)
  const dictationState = useAppStore((s) => s.dictationState)
  const voiceSettings = useAppStore((s) => s.settings?.voice)
  const trackInsertion = voiceSettings?.spokenNativeChatReplies === true ? onInserted : undefined
  const [pressed, setPressed] = useState(false)
  const isDictating =
    pressed ||
    dictationState === 'starting' ||
    dictationState === 'listening' ||
    dictationState === 'stopping'
  const voiceOn = voiceSettings?.enabled === true
  const buttonDisabled = !isDictating && (disabled || !voiceOn)

  useEffect(() => {
    const root = rootRef.current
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
        trackInsertion?.(currentEditor.getValue())
        return true
      }
      const current = readNativeChatComposerDraft(draftScopeKey).text
      const { leading, trailing } = dictationSeparators(current, dictated, '')
      const next = `${current}${leading}${dictated}${trailing}`
      currentEditor?.setValue(next)
      updateNativeChatComposerDraft(draftScopeKey, { text: next }, 'immediate')
      trackInsertion?.(next)
      return true
    })
    const unregisterOwner = registerDictationInputOwner(root, {
      focusInput: () => editor.current?.focus()
    })
    return () => {
      unregisterTarget()
      unregisterOwner()
    }
  }, [draftScopeKey, editor, trackInsertion])

  const toggle = useCallback(() => {
    if (isDictating) {
      dispatchDictationControl('stop')
    } else if (!buttonDisabled) {
      editor.current?.focus()
      dispatchDictationControl('toggle')
    }
  }, [buttonDisabled, editor, isDictating])

  const holdStart = useCallback(() => {
    if (buttonDisabled || isDictating) {
      return
    }
    setPressed(true)
    editor.current?.focus()
    dispatchDictationControl('start')
  }, [buttonDisabled, editor, isDictating])

  const holdEnd = useCallback(() => {
    setPressed(false)
    dispatchDictationControl('stop')
  }, [])

  const sendAfterDictation = useSendAfterDictation<SendIntent>(rootRef, (intent) => {
    submit(intent ?? 'send')
  })

  const button =
    voiceOn || isDictating ? (
      <DictationButton
        disabled={buttonDisabled}
        isDictating={isDictating}
        isHoldMode={voiceSettings?.dictationMode === 'hold'}
        onToggle={toggle}
        onHoldStart={holdStart}
        onHoldEnd={holdEnd}
      />
    ) : null

  return { rootRef, isDictating, sendAfterDictation, button }
}
