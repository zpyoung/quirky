import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export type TurnRowKind = 'bubble' | 'run' | 'card' | 'notice'

/**
 * The wrapper every planned row of a turn draws in. Bubbles and cards take their content's width
 * up to the column; a run draws its rail; a notice sits centered between the messages.
 */
export function TurnBlockFrame({
  kind,
  children
}: {
  kind: TurnRowKind
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      data-turn-row={kind}
      className={cn(
        'min-w-0',
        kind === 'bubble' && 'flex flex-col items-start',
        kind === 'run' &&
          'ml-1 flex flex-col border-l-2 border-border py-1 pl-3 text-chat-foreground-faint',
        kind === 'notice' && 'py-1 text-center *:justify-center'
      )}
    >
      {children}
    </div>
  )
}
