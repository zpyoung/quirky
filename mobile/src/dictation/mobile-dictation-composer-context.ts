import { createContext, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import {
  splitDraftForDictation,
  type MobileDictationAnchor
} from './mobile-dictation-text-insertion'

export type MobileNativeChatDictationPreview = {
  readonly scope: string | null
  readonly anchor: MobileDictationAnchor | null
  readonly text: string
}

// Every chat composer on the session screen reads it; only the one whose scope it names draws it.
export const MobileNativeChatDictationPreviewContext =
  createContext<MobileNativeChatDictationPreview | null>(null)

export type ChatComposerDictationTarget = {
  readonly readAnchor: () => MobileDictationAnchor | null
  readonly placeCaret: (at: number) => void
}

const composerTargets = new Map<string, ChatComposerDictationTarget>()

export function readChatComposerDictationTarget(
  scope: string | null | undefined
): ChatComposerDictationTarget | null {
  return scope ? (composerTargets.get(scope) ?? null) : null
}

// The composer's side of dictation: remembers its selection for start/insert, and splits the draft for live words.
export function useMobileNativeChatComposerDictation({
  scope,
  value,
  placeCaret
}: {
  scope: string
  value: string
  placeCaret: (at: number) => void
}) {
  const selectionRef = useRef<MobileDictationAnchor | null>(null)
  const placeCaretRef = useRef(placeCaret)
  useLayoutEffect(() => {
    placeCaretRef.current = placeCaret
  })
  useLayoutEffect(() => {
    selectionRef.current = null
  }, [scope])

  useEffect(() => {
    if (!scope) {
      return
    }
    const entry: ChatComposerDictationTarget = {
      readAnchor: () => selectionRef.current,
      placeCaret: (at) => {
        selectionRef.current = null
        placeCaretRef.current(at)
      }
    }
    composerTargets.set(scope, entry)
    return () => {
      if (composerTargets.get(scope) === entry) {
        composerTargets.delete(scope)
      }
    }
  }, [scope])

  const heard = useContext(MobileNativeChatDictationPreviewContext)
  const preview =
    heard && heard.text !== '' && heard.scope === (scope || null)
      ? { ...splitDraftForDictation(value, heard.text, heard.anchor), text: heard.text }
      : null

  return {
    preview,
    readSelection: (anchor: MobileDictationAnchor) => {
      selectionRef.current = anchor
    }
  }
}
