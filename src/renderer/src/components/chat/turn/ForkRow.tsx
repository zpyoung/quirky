import { GitFork } from 'lucide-react'
import { translate } from '@/i18n/i18n'

/** Marks where copied history ends and the fork begins. */
export function ForkRow({ fromTitle }: { fromTitle?: string | undefined }): React.JSX.Element {
  return (
    <div
      role="status"
      data-chat-row="fork"
      className="flex items-center gap-2 text-xs text-chat-foreground-faint"
    >
      <GitFork className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">
        {fromTitle
          ? translate('components.chat.turn.forkedFrom', 'Forked from {{title}}', {
              title: fromTitle
            })
          : translate('components.chat.turn.forkedFromAnother', 'Forked from another chat')}
      </span>
    </div>
  )
}
