import type { TerminalDocumentScope } from './document-scope'
import { cellColToStringIndex, getLineText } from './cell-geometry'
import { viewportToCell } from './viewport-cell'
import { findFileUrlAtColumn, findUrlAtColumn } from '../terminal-webview-url-tap'

export function fileUrlAtViewportPoint(
  scope: TerminalDocumentScope,
  clientX: number,
  clientY: number
) {
  const cell = viewportToCell(scope, clientX, clientY)
  if (!cell) {
    return null
  }
  return findFileUrlAtColumn(
    getLineText(scope, cell.row),
    cellColToStringIndex(scope, cell.row, cell.col)
  )
}

export function urlAtViewportPoint(scope: TerminalDocumentScope, clientX: number, clientY: number) {
  const cell = viewportToCell(scope, clientX, clientY)
  if (!cell) {
    return null
  }
  // Map the cell column to a string index so wide chars earlier on the line
  // don't shift the match column off the tapped URL.
  return findUrlAtColumn(
    getLineText(scope, cell.row),
    cellColToStringIndex(scope, cell.row, cell.col)
  )
}
