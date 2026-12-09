import type { Terminal } from '@xterm/headless'
import type { RuntimeTerminalRowMetadata } from '../../shared/runtime-terminal-contracts'

export type HeadlessTerminalRow = { text: string; metadata: RuntimeTerminalRowMetadata }

function terminalRowRange(terminal: Terminal, limit?: number) {
  const buffer = terminal.buffer.active
  return {
    buffer,
    start:
      limit === undefined
        ? buffer.viewportY
        : Math.max(0, buffer.length - Math.max(0, Math.floor(limit))),
    end: limit === undefined ? buffer.viewportY + terminal.rows : buffer.length
  }
}

export function readHeadlessTerminalLines(terminal: Terminal, limit?: number): string[] {
  const { buffer, start, end } = terminalRowRange(terminal, limit)
  const lines: string[] = []
  for (let row = start; row < end; row += 1) {
    lines.push(buffer.getLine(row)?.translateToString(true) ?? '')
  }
  return lines
}

/** Reads the viewport up from its bottom row, stopping once `maxNonBlank` rows hold text or after `maxRows` rows. */
export function readHeadlessTerminalBottomLines(
  terminal: Terminal,
  maxNonBlank: number,
  maxRows: number
): string[] {
  const { buffer, start, end } = terminalRowRange(terminal)
  const lowest = Math.max(start, end - maxRows)
  const lines: string[] = []
  let nonBlank = 0
  for (let row = end - 1; row >= lowest && nonBlank < maxNonBlank; row -= 1) {
    // cells past the grid width survive a shrink until a repaint, so cut at the edge
    const text = buffer.getLine(row)?.translateToString(false, 0, terminal.cols).trimEnd() ?? ''
    nonBlank += text.trim().length > 0 ? 1 : 0
    lines.push(text)
  }
  return lines.toReversed()
}

export function readHeadlessTerminalRows(
  terminal: Terminal,
  limit?: number
): HeadlessTerminalRow[] {
  const { buffer, start, end } = terminalRowRange(terminal, limit)
  const rows: HeadlessTerminalRow[] = []
  for (let row = start; row < end; row += 1) {
    const line = buffer.getLine(row)
    const text = line?.translateToString(true) ?? ''
    rows.push({
      text,
      metadata: {
        wrapped: line?.isWrapped ?? false,
        trailingSpaces: buffer.getLine(row + 1)?.isWrapped
          ? (line?.translateToString(false).length ?? text.length) - text.length
          : 0
      }
    })
  }
  return rows
}
