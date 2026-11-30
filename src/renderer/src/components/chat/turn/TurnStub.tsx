import { ChevronRight } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'

/** The one-line summary that stands in for a settled turn's work rail and opens it in place. */
export function TurnStub({
  summary,
  expanded,
  onToggle
}: {
  summary: string
  expanded: boolean
  onToggle: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      data-chat-row="turn-stub"
      className="my-1 flex w-full min-w-0 items-center gap-1.5 rounded-sm py-0.5 text-left text-sm text-chat-foreground-faint hover:bg-accent/20 hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <ChevronRight
        className={cn(
          'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
          expanded && 'rotate-90'
        )}
        aria-hidden="true"
      />
      <span className="min-w-0 truncate">
        {translate('components.chat.turn.stub.summary', summary, { summary })}
      </span>
    </button>
  )
}
