import { TriangleAlert, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'

/**
 * What a refused or unconfirmed harness switch leaves above the composer, drawn like a transcript
 * error row: the words, then the two ways on. The words say where the chat is, so nothing here
 * repeats or undoes anything.
 */
export function SwitchErrorRow({
  text,
  onPickAnother,
  onOpenAccounts,
  onDismiss
}: {
  text: string
  onPickAnother: () => void
  onOpenAccounts: () => void
  onDismiss: () => void
}): React.JSX.Element {
  return (
    <div
      role="alert"
      data-chat-row="switch-error"
      className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-card px-3 py-2 text-sm text-card-foreground"
    >
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{text}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={translate('components.chat.turn.switchErrorDismiss', 'Dismiss')}
          onClick={onDismiss}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-wrap gap-2 pl-6">
        <Button type="button" variant="outline" size="xs" onClick={onPickAnother}>
          {translate('components.chat.turn.switchPickAnother', 'Pick another engine')}
        </Button>
        <Button type="button" variant="outline" size="xs" onClick={onOpenAccounts}>
          {translate('components.chat.turn.switchOpenAccounts', 'Open Accounts')}
        </Button>
      </div>
    </div>
  )
}
