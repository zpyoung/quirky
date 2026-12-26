import { GitFork } from 'lucide-react'
import type { RenderItemOf } from '../chat-turns'
import { translate } from '@/i18n/i18n'

/** Opens a chat made from another one: says which. */
export function ForkRow({ item }: { item: RenderItemOf<'fork'> }): React.JSX.Element {
  const { fromTitle, freshStart } = item.body
  return (
    <div
      role="status"
      data-chat-row="fork"
      className="flex items-center gap-2 text-xs text-chat-foreground-faint"
    >
      <GitFork className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">
        {freshStart
          ? fromTitle
            ? translate('components.chat.turn.startedFreshFrom', 'Started fresh from {{title}}', {
                title: fromTitle
              })
            : translate(
                'components.chat.turn.startedFreshFromAnother',
                'Started fresh from another chat'
              )
          : fromTitle
            ? translate('components.chat.turn.forkedFrom', 'Forked from {{title}}', {
                title: fromTitle
              })
            : translate('components.chat.turn.forkedFromAnother', 'Forked from another chat')}
      </span>
    </div>
  )
}
