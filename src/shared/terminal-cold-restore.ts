import type { TerminalOscLinkRange } from './terminal-osc-link-ranges'

/** Saved history a fresh shell starts below after a crash or sleep. */
export type TerminalColdRestore = {
  scrollback: string
  cwd: string
  /** Optional for compatibility with restore payloads from older app code. */
  cols?: number
  rows?: number
  /** Cursor move that puts the new shell below the history; absent from older hosts. */
  shellPositionAnsi?: string
  oscLinks?: TerminalOscLinkRange[]
}
