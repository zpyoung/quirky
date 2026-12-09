import type { IBufferCell, IBufferLine, Terminal } from '@xterm/headless'

function viewportRows(rows: number): number {
  return Math.max(1, Math.floor(Number.isFinite(rows) ? rows : 24))
}

// reset stale TUI margins and origin mode before moving the cursor
function groundAtRow(row: number): string {
  return `\x1b[?6l\x1b[r\x1b[${row};1H`
}

/**
 * Where a fresh shell starts after restored history when the grid is unknown: a new last row, so
 * the history stays in view. The dead process's cursor can sit mid-screen (an agent's input box),
 * so the start never depends on it.
 */
export function buildFreshShellViewportSequence(rows: number): string {
  return `${groundAtRow(viewportRows(rows))}\r\n`
}

function rowHasVisibleStyling(line: IBufferLine, cols: number, cell: IBufferCell): boolean {
  for (let col = 0; col < cols; col++) {
    const attr = line.getCell(col, cell)
    if (
      attr &&
      (!attr.isBgDefault() ||
        attr.isInverse() ||
        attr.isUnderline() ||
        attr.isOverline() ||
        attr.isStrikethrough())
    ) {
      return true
    }
  }
  return false
}

/** Place a new shell below the last recovered row, including styled blank cells. */
export function buildFreshShellAfterHistorySequence(
  terminal: Pick<Terminal, 'buffer' | 'cols' | 'rows'>
): string {
  const {
    cols,
    rows,
    buffer: { normal }
  } = terminal
  const cell = normal.getNullCell()
  for (let row = rows; row >= 1; row--) {
    const line = normal.getLine(normal.baseY + row - 1)
    if (line && (line.translateToString(true).trim() || rowHasVisibleStyling(line, cols, cell))) {
      // a hard line feed clears a reused row's wrap flag and scrolls only when the viewport is full
      return `${groundAtRow(row)}\r\n`
    }
  }
  return groundAtRow(1)
}
