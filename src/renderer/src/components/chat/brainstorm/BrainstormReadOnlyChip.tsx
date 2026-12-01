import { Lock } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'

/** The header's mark that this chat is a brainstorm; it says so while the agent cannot edit files.
 *  Given `onOpenPanel`, it reopens the brainstorm panel. */
export function BrainstormReadOnlyChip({
  readOnly,
  onOpenPanel
}: {
  readOnly: boolean
  onOpenPanel?: () => void
}): React.JSX.Element {
  const words = readOnly
    ? translate('components.chat.brainstorm.readOnlyChip', 'Read-only until hand-off')
    : translate('components.chat.brainstorm.chip', 'Brainstorm')
  const content = (
    <>
      {readOnly ? <Lock aria-hidden="true" /> : null}
      {words}
    </>
  )
  if (!onOpenPanel) {
    return (
      <Badge variant="outline" data-brainstorm-chip="">
        {content}
      </Badge>
    )
  }
  return (
    <Badge variant="outline" asChild>
      <button
        type="button"
        data-brainstorm-chip=""
        title={translate('components.chat.brainstorm.showPanel', 'Show the brainstorm panel')}
        onClick={onOpenPanel}
      >
        {content}
      </button>
    </Badge>
  )
}
