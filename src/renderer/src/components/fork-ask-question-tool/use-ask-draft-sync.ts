import { useCallback, useEffect, useRef } from 'react'
import type { AskPartial } from '../../../../shared/fork-ask-question-tool/ask-question-schema'

/** Coalesces rapid keystrokes into far fewer `ask.updatePartial` calls while keeping restart-resilience current. */
const DRAFT_UPDATE_DEBOUNCE_MS = 500

/**
 * Debounces an ask's draft to whichever host holds it. A draft still waiting when the ask changes
 * or the caller unmounts is sent then, so the last keystrokes are not lost.
 */
export function useAskDraftSync(
  askId: string | null,
  send: (askId: string, partial: AskPartial) => void
): (partial: AskPartial) => void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef<(() => void) | null>(null)

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const pending = pendingRef.current
    pendingRef.current = null
    pending?.()
  }, [])
  // a pending draft belongs to the ask that wrote it
  useEffect(() => flush, [askId, flush])

  return useCallback(
    (partial: AskPartial) => {
      if (!askId) {
        return
      }
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
      }
      pendingRef.current = () => send(askId, partial)
      timerRef.current = setTimeout(flush, DRAFT_UPDATE_DEBOUNCE_MS)
    },
    [askId, flush, send]
  )
}
