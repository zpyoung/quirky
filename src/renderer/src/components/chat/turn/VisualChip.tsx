import { LayoutDashboard } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { RenderItemOf } from '../chat-turns'
import { viewInteractionState } from '../../../../../shared/view-spec/view-interaction-record'
import { visualItemTitle } from '../../../../../shared/view-spec/visual-item-title'

/** Whether a decision in the panel still wants an answer; undefined for a view that asks nothing. */
function decisionWords(item: RenderItemOf<'visual'>): string | undefined {
  switch (viewInteractionState(item.body)?.status) {
    case 'available':
      return translate('components.chat.turn.visualAsks', 'Needs an answer')
    case 'answered':
      return translate('components.chat.turn.visualAnswered', 'Answered')
    default:
      return undefined
  }
}

/** A visual the agent drew in this turn: `title vN`, opening it in the visual panel. */
export function VisualChip({
  item,
  onOpen
}: {
  item: RenderItemOf<'visual'>
  onOpen: (viewId: string) => void
}): React.JSX.Element {
  const decision = decisionWords(item)
  const { viewId, version, closed } = item.body
  const versioned = translate('components.chat.turn.visualVersioned', '{{title}} v{{version}}', {
    title:
      visualItemTitle(item.body) ?? translate('components.chat.turn.visualDefaultTitle', 'Visual'),
    version
  })
  const label = closed
    ? translate('components.chat.turn.visualClosed', '{{label}} (closed)', { label: versioned })
    : versioned
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      className="self-start"
      data-chat-row="visual"
      title={translate(
        'components.chat.turn.openVisualInPanel',
        'Open {{label}} in the visual panel',
        {
          label
        }
      )}
      onClick={() => onOpen(viewId)}
    >
      <LayoutDashboard aria-hidden="true" />
      <span className="min-w-0 truncate">{label}</span>
      {decision && <span className="shrink-0 text-muted-foreground">{decision}</span>}
    </Button>
  )
}
