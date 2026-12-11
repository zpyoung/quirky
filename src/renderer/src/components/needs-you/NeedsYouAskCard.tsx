import { RuntimeAskCard } from '@/components/fork-ask-question-tool/RuntimeAskCard'
import type { AskCardModel } from '@/components/fork-ask-question-tool/ask-card-model'
import { translate } from '@/i18n/i18n'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/runtime-client-target'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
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
  return (
    <RuntimeAskCard
      key={model.askId}
      model={model}
      target={runtimeTargetForOwnerEnvironment(entry.host.environmentId)}
      onCommitted={() =>
        onOutcome({
          kind: 'sent',
          message: translate('components.needsYou.sentAsk', 'Sent your answer.')
        })
      }
    />
  )
}
