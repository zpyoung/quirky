import { Eye, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { ScreenContext } from '../../../../shared/avatar/avatar-types'

/**
 * What the avatar sees with your message. Above the composer it carries a clear button that drops
 * the context for the next send; in the transcript it is read-only.
 */
export function AvatarContextChip({
  context,
  onClear
}: {
  context: ScreenContext
  onClear?: () => void
}): React.JSX.Element {
  return (
    <div
      data-testid="avatar-context-chip"
      className="inline-flex max-w-full items-center gap-1.5 self-start rounded-md border border-border bg-secondary px-2 py-0.5 text-xs text-secondary-foreground"
    >
      <Eye className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      <span className="shrink-0 text-muted-foreground">
        {translate('components.avatar.context.seeing', 'Seeing')}
      </span>
      <span className="min-w-0 truncate">{context.label}</span>
      {onClear ? (
        <Button
          variant="ghost"
          size="icon-xs"
          className="size-4"
          aria-label={translate(
            'components.avatar.context.clear',
            "Don't send what you're looking at"
          )}
          onClick={onClear}
        >
          <X className="size-3" aria-hidden />
        </Button>
      ) : null}
    </div>
  )
}
