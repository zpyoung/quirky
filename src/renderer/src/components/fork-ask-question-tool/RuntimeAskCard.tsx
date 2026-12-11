import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { runtimeTargetEnvironmentId } from '@/runtime/runtime-client-target'
import type { AskAnswers } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { AskCard } from './AskCard'
import type { AskCardModel } from './ask-card-model'
import { useAskDraftPersistence } from './use-ask-draft-persistence'

export function RuntimeAskCard({
  model,
  target,
  onCommitted
}: {
  model: AskCardModel
  target: RuntimeClientTarget
  onCommitted?: () => void
}): React.JSX.Element {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const persistDraft = useAskDraftPersistence(model.askId, runtimeTargetEnvironmentId(target))
  const handleError = (caught: unknown): void => {
    setError(
      readIpcErrorDetail(caught) ??
        translate('components.needsYou.sendFailed', "Couldn't send your answer.")
    )
  }
  const submit = (answers: AskAnswers, skipped: string[]): void => {
    setSubmitting(true)
    setError(null)
    void callRuntimeRpc<{ committed: boolean }>(target, 'ask.answer', {
      askId: model.askId,
      answers,
      skipped
    })
      .then(({ committed }) => {
        if (committed) {
          onCommitted?.()
        } else {
          setError(translate('components.needsYou.askGone', 'That question is no longer waiting.'))
        }
      })
      .catch(handleError)
      .finally(() => setSubmitting(false))
  }
  return (
    <AskCard
      key={model.askId}
      model={model}
      onSubmit={submit}
      onCancel={() => {
        void callRuntimeRpc(target, 'ask.cancel', { askId: model.askId }).catch(handleError)
      }}
      onDraftChange={(partial) => {
        setError(null)
        persistDraft(partial)
      }}
      isSubmitting={submitting}
      submitError={error}
    />
  )
}
