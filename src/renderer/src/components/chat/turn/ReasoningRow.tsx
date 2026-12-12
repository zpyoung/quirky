import { ChevronRight } from 'lucide-react'
import { formatNativeChatTurnClock } from '../../../../../shared/native-chat-turn-layout'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useChatFindStepDisclosure } from '../chat-find-reveal'

/**
 * The agent's reasoning: a two-line tail of the newest text while it streams, then a
 * "Thought for Ns" disclosure that opens to all of it. Find opens it while it shows a match inside.
 */
export function ReasoningRow({
  text,
  streaming,
  durationMs
}: {
  text: string
  streaming: boolean
  durationMs?: number
}): React.JSX.Element {
  const { open, onToggle } = useChatFindStepDisclosure(false)
  if (streaming) {
    return (
      <div
        data-chat-row="reasoning"
        data-chat-find-field="text"
        className="flex max-h-10 flex-col justify-end overflow-hidden text-sm text-chat-foreground-faint italic [overflow-wrap:anywhere]"
      >
        {text.trim() === ''
          ? translate('components.chat.turn.reasoning.thinking', 'Thinking…')
          : text}
      </div>
    )
  }
  const label =
    durationMs === undefined
      ? translate('components.chat.turn.reasoning.thought', 'Thought')
      : translate('components.chat.turn.reasoning.thoughtFor', 'Thought for {{duration}}', {
          duration: formatNativeChatTurnClock(Math.max(1, Math.round(durationMs / 1000)))
        })
  return (
    <details data-chat-row="reasoning" open={open} onToggle={onToggle}>
      <summary className="flex cursor-pointer items-center gap-1.5 py-0.5 text-sm text-chat-foreground-faint">
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
            open && 'rotate-90'
          )}
          aria-hidden="true"
        />
        {label}
      </summary>
      <p
        data-chat-find-field="text"
        className="ml-5 whitespace-pre-wrap text-sm text-chat-foreground-faint italic [overflow-wrap:anywhere]"
      >
        {text}
      </p>
    </details>
  )
}
