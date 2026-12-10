import { ClipboardList } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'

export function InteractionModeButton({
  planning,
  updateRequired,
  disabled,
  onToggle
}: {
  planning: boolean
  updateRequired: boolean
  disabled: boolean
  onToggle: () => void
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant={planning ? 'secondary' : 'ghost'}
      size="xs"
      className="shrink-0"
      aria-label={translate('components.chat.composer.planMode', 'Plan mode')}
      aria-pressed={planning}
      title={
        updateRequired
          ? translate(
              'components.chat.composer.interactionModeUpdateHost',
              'Update the host to change Build or Plan mode.'
            )
          : undefined
      }
      disabled={disabled}
      onClick={onToggle}
    >
      <ClipboardList className="size-3.5" />
      <span className="hidden @md/toolbar:inline">
        {updateRequired
          ? translate('components.chat.composer.buildPlanUpdate', 'Plan (update host)')
          : planning
            ? translate('components.chat.composer.plan', 'Plan')
            : translate('components.chat.composer.build', 'Build')}
      </span>
    </Button>
  )
}
