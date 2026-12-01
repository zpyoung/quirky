import { ChevronRight } from 'lucide-react'
import {
  formatNativeChatTurnClock,
  type NativeChatTurnLayout
} from '../../../../../shared/native-chat-turn-layout'
import { NATIVE_CHAT_TURN_STATUS_COPY } from '../../../../../shared/native-chat-turn-status'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'

const stubCopy = (
  key: 'stubNote' | 'stubNotes' | 'stubThought' | 'stubToolRun' | 'stubToolRuns',
  options: Record<string, string> = {}
): string =>
  translate(`components.native-chat.status.${key}`, NATIVE_CHAT_TURN_STATUS_COPY[key], options)

/** Composes the stub from translated parts, in the order and with the omissions of the shared
 *  `nativeChatTurnStubLabel`. */
function stubSummary(stub: NativeChatTurnLayout['stub']): string {
  const parts: string[] = []
  if (stub.notes > 0) {
    parts.push(
      stub.notes === 1 ? stubCopy('stubNote') : stubCopy('stubNotes', { count: String(stub.notes) })
    )
  }
  if (stub.reasoningMs > 0) {
    const seconds = Math.max(1, Math.round(stub.reasoningMs / 1000))
    parts.push(stubCopy('stubThought', { value0: formatNativeChatTurnClock(seconds) }))
  }
  if (stub.toolRuns > 0) {
    parts.push(
      stub.toolRuns === 1
        ? stubCopy('stubToolRun')
        : stubCopy('stubToolRuns', { count: String(stub.toolRuns) })
    )
  }
  return parts.join(' · ')
}

/** The one-line summary that stands in for a settled turn's work rail and opens it in place. */
export function TurnStub({
  stub,
  expanded,
  onToggle
}: {
  stub: NativeChatTurnLayout['stub']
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
      <span className="min-w-0 truncate">{stubSummary(stub)}</span>
    </button>
  )
}
