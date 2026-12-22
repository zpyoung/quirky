import type { ReactNode } from 'react'
import type { ChatBlock, ChatTurn } from '../chat-turns'

/**
 * How a plugin's view changes what a turn's rows draw. The turn's number, layout, folding, stub and
 * footer come from the turn either way. The built-in Chat passes none.
 */
export type ChatTurnRows = {
  /** Draws the person's message, where `drawn` is the built-in's. */
  user(itemId: string, drawn: ReactNode): ReactNode
  /** Draws one block's rows, where `draw` is how the built-in draws a block. Null draws none. */
  block(turn: ChatTurn, block: ChatBlock, draw: (block: ChatBlock) => ReactNode): ReactNode
  /** Rows the built-in draws nothing for, each standing before the block at `before`. */
  added(turn: ChatTurn): readonly { key: string; before: number; node: ReactNode }[]
}
