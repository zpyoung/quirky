import { useState } from 'react'
import { AskCard } from '@/components/fork-ask-question-tool/AskCard'
import type { AskCardModel } from '@/components/fork-ask-question-tool/ask-card-model'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import type { AskAnswers } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import { answerAskOnHost, cancelAskOnHost } from './needs-you-client'
import type { RowOutcome } from './needs-you-outcome'

/**
 * The ask's own card, for asks that need more than a button: several questions, a text or
 * number field, or a host without a ledger. It answers through `ask.answer` on the asking host.
 */
export function NeedsYouAskCard({
  entry,
  model,
  onOutcome
}: {
  entry: NeedsYouEntry
  model: AskCardModel
  onOutcome: (outcome: RowOutcome) => void
}): React.JSX.Element {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = (answers: AskAnswers, skipped: string[]): void => {
    setSubmitting(true)
    setError(null)
    answerAskOnHost(entry.host, model.askId, answers, skipped)
      .then((committed) => {
        if (committed) {
          onOutcome({
            kind: 'sent',
            message: translate('components.needsYou.sentAsk', 'Sent your answer.')
          })
        } else {
          setError(translate('components.needsYou.askGone', 'That question is no longer waiting.'))
        }
      })
      .catch((caught: unknown) => {
        setError(
          readIpcErrorDetail(caught) ??
            translate('components.needsYou.sendFailed', "Couldn't send your answer.")
        )
      })
      .finally(() => setSubmitting(false))
  }
  return (
    <AskCard
      key={model.askId}
      model={model}
      onSubmit={submit}
      onCancel={() => void cancelAskOnHost(entry.host, model.askId)}
      isSubmitting={submitting}
      submitError={error}
    />
  )
}
