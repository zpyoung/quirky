import { Card } from '@/components/ui/card'
import { SecuritySurface } from '@/components/ui/security-surface'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { AskCardModel } from './ask-card-model'
import { RuntimeAskCard } from './RuntimeAskCard'

export function AskPromptCard({
  model,
  target
}: {
  model: AskCardModel
  target: RuntimeClientTarget
}): React.JSX.Element {
  return (
    <SecuritySurface>
      <Card
        role="region"
        aria-label={translate(
          'components.globalAskPrompt.label',
          'Request waiting for your answer'
        )}
        className="max-h-[min(420px,calc(100vh-120px))] gap-0 overflow-hidden py-0"
      >
        <RuntimeAskCard key={model.askId} model={model} target={target} />
      </Card>
    </SecuritySurface>
  )
}
