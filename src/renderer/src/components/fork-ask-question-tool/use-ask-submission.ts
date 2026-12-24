import { useCallback, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { AskAnswers } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'

/** Delivers one card's answer, retaining a retryable failure until the next attempt or edit. */
export function useAskSubmission(askId: string | null): {
  isSubmitting: boolean
  submitError: string | null
  onSubmit: (answers: AskAnswers, skipped: string[]) => void
  clearSubmitError: () => void
} {
  const inFlight = useRef(new Set<string>())
  const [submittingAskId, setSubmittingAskId] = useState<string | null>(null)
  const [submitFailure, setSubmitFailure] = useState<{ askId: string; message: string } | null>(
    null
  )
  const clearSubmitError = useCallback(() => setSubmitFailure(null), [])
  const onSubmit = useCallback(
    (answers: AskAnswers, skipped: string[]) => {
      if (!askId || inFlight.current.has(askId)) {
        return
      }
      inFlight.current.add(askId)
      setSubmittingAskId(askId)
      setSubmitFailure(null)
      void callRuntimeRpc<{ committed: boolean }>({ kind: 'local' }, 'ask.answer', {
        askId,
        answers,
        skipped
      })
        .then((result) => {
          if (!result.committed) {
            setSubmitFailure({
              askId,
              message: translate(
                'components.fork-ask-question-tool.askCard.submitNotCommitted',
                'This question was already answered or closed elsewhere.'
              )
            })
          }
        })
        .catch((error: unknown) => {
          console.error('Failed to submit ask answer:', error)
          setSubmitFailure({
            askId,
            message: translate(
              'components.fork-ask-question-tool.askCard.submitFailed',
              "Couldn't submit your answer: {{reason}}",
              { reason: error instanceof Error ? error.message : String(error) }
            )
          })
        })
        .finally(() => {
          inFlight.current.delete(askId)
          setSubmittingAskId((current) => (current === askId ? null : current))
        })
    },
    [askId]
  )

  return {
    isSubmitting: askId !== null && submittingAskId === askId,
    submitError: askId !== null && submitFailure?.askId === askId ? submitFailure.message : null,
    onSubmit,
    clearSubmitError
  }
}
