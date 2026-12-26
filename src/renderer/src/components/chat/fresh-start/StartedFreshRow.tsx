import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useChatTurnEnv } from '../turn/chat-turn-env'

/** Where the request of a stalled chat went on. */
export function StartedFreshRow({ sessionId }: { sessionId: string }): React.JSX.Element {
  const { onForked, liveAgent } = useChatTurnEnv()
  return (
    <div
      role="status"
      data-chat-row="started-fresh"
      className="flex items-center gap-2 text-xs text-chat-foreground-faint"
    >
      <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0">
        {translate(
          'components.chat.freshStart.goesOn',
          'This request goes on in a new chat, started fresh. Nothing here was changed.'
        )}
      </span>
      {onForked && liveAgent ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => onForked(sessionId, liveAgent)}
        >
          {translate('components.chat.freshStart.openNew', 'Open')}
        </Button>
      ) : null}
    </div>
  )
}
