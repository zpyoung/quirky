import { useCallback, useEffect, useRef } from 'react'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/runtime-client-target'
import type { AskPartial } from '../../../../shared/fork-ask-question-tool/ask-question-schema'

const DRAFT_UPDATE_DEBOUNCE_MS = 500

export function useAskDraftPersistence(
  askId: string | null,
  environmentId: string | null
): (partial: AskPartial) => void {
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; partial: AskPartial } | null>(null)
  const flush = useCallback(() => {
    if (askId === null || pending.current === null) {
      return
    }
    const { timer, partial } = pending.current
    pending.current = null
    clearTimeout(timer)
    void callRuntimeRpc(runtimeTargetForOwnerEnvironment(environmentId), 'ask.updatePartial', {
      askId,
      partial
    }).catch((error: unknown) => console.error('Failed to update ask partial:', error))
  }, [askId, environmentId])

  // Closing or switching cards must not throw away the last edit.
  useEffect(() => flush, [flush])
  return useCallback(
    (partial: AskPartial) => {
      if (askId === null) {
        return
      }
      if (pending.current !== null) {
        clearTimeout(pending.current.timer)
      }
      pending.current = { timer: setTimeout(flush, DRAFT_UPDATE_DEBOUNCE_MS), partial }
    },
    [askId, flush]
  )
}
