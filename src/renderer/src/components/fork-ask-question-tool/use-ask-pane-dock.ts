import { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store'
import { unwrapRuntimeRpcResult } from '@/runtime/runtime-rpc-result'
import { selectHeadAsk } from '@/store/slices/fork-ask-question-tool/asks'
import type { AskAnswers } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskPartial } from '../../../../shared/fork-ask-question-tool/ask-question-schema'
import type { AskCardModel } from './ask-card-model'
import { cancelAsk } from './cancel-ask'
import { useAskDraftSync } from './use-ask-draft-sync'
import { useAskSubmission } from './use-ask-submission'

function sendPartial(askId: string, partial: AskPartial): void {
  void window.api.runtime
    .call({ method: 'ask.updatePartial', params: { askId, partial } })
    .then((response) => unwrapRuntimeRpcResult(response))
    .catch((error: unknown) => console.error('Failed to update ask partial:', error))
}

export type AskPaneDock = {
  /** Null when there is no head ask, or the head ask has no spec yet. */
  model: AskCardModel | null
  isSubmitting: boolean
  /** Why the last submit did not land; null until one fails, and cleared by the next attempt or edit. */
  submitError: string | null
  onSubmit: (answers: AskAnswers, skipped: string[]) => void
  onCancel: () => void
  onDraftChange: (partial: AskPartial) => void
}

/**
 * Docks the pane's head ask: narrows the store's `spec: AskSpec | null` card down to what
 * `AskCard` requires, and wires submit/cancel through the runtime RPC bridge. A head entry with
 * no spec yet is not a bug — a status-only event can arrive before the one carrying the spec —
 * so it narrows to `null` and the caller renders nothing (tech.md § C8).
 *
 * `paneKey` is nullable so a host that renders outside any pane — the right-sidebar panel, which
 * follows whichever session is focused — can call it unconditionally.
 */
export function useAskPaneDock(paneKey: string | null): AskPaneDock {
  const entry = useAppStore((state) => selectHeadAsk(state, paneKey))
  const model = useMemo<AskCardModel | null>(() => {
    if (!entry?.spec) {
      return null
    }
    return {
      askId: entry.askId,
      status: entry.status,
      spec: entry.spec,
      partial: entry.partial,
      result: entry.result
    }
  }, [entry])

  const askId = model?.askId ?? null
  const { isSubmitting, submitError, onSubmit, clearSubmitError } = useAskSubmission(askId)

  const onCancel = useCallback(() => {
    if (askId) {
      cancelAsk(askId)
    }
  }, [askId])

  const syncDraft = useAskDraftSync(askId, sendPartial)
  const onDraftChange = useCallback(
    (partial: AskPartial) => {
      clearSubmitError()
      syncDraft(partial)
    },
    [clearSubmitError, syncDraft]
  )

  return {
    model,
    isSubmitting,
    submitError,
    onSubmit,
    onCancel,
    onDraftChange
  }
}
