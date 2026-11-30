import type { ReactNode } from 'react'
import type { NativeChatTurnPlace } from '../../../../../shared/native-chat-turn-layout'
import { cn } from '@/lib/utils'

/**
 * The wrapper every block of a turn draws in. A place change only swaps classes, so a block that
 * moves from answer to rail keeps its state. Adjacent rail frames meet edge to edge, which is why
 * a frame pads itself instead of relying on the turn's gap: the left border reads as one line.
 */
export function TurnBlockFrame({
  place,
  hidden,
  children
}: {
  place: NativeChatTurnPlace
  hidden: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      data-turn-place={place}
      className={cn(
        'min-w-0 border-l-2 py-1 transition-[color,margin,padding,border-color] duration-150 motion-reduce:transition-none',
        place === 'rail' && 'ml-1 border-border pl-3 text-chat-foreground-faint',
        place === 'answer' && 'ml-0 border-transparent pl-0 text-chat-foreground',
        place === 'card' && 'ml-0 border-transparent pl-0',
        hidden && 'hidden'
      )}
    >
      {children}
    </div>
  )
}
