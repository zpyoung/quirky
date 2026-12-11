import { cellColToStringIndex, getLineText } from './cell-geometry'
import {
  resolveTerminalOscLinkTarget,
  type TerminalOscLinkTarget
} from '../terminal-osc-link-target'
import type {
  TerminalDocumentLine,
  TerminalDocumentScope,
  TerminalInitialOscLink,
  TerminalOscLinkService
} from './document-scope'

const UNAVAILABLE_OSC_TARGET = { kind: 'unavailable' } as const

// Why: OSC 8 links can render as labels like "#1234"; the URI lives in
// xterm's internal link service, so every access is guarded and falls through.
export function oscLinkService(scope: TerminalDocumentScope): TerminalOscLinkService | null {
  try {
    const core = scope.term && scope.term._core
    if (!core) {
      return null
    }
    return (
      core._oscLinkService || (core._inputHandler && core._inputHandler._oscLinkService) || null
    )
  } catch {
    return null
  }
}

export function oscLinkAtCell(
  scope: TerminalDocumentScope,
  row: number,
  col: number
): TerminalOscLinkTarget | typeof UNAVAILABLE_OSC_TARGET | null {
  const line = scope.term?.buffer.active.getLine(row)
  const urlId = line && oscLinkIdAtCell(line, col)
  if (!urlId) {
    return initialOscLinkAtCell(scope, row, col)
  }
  try {
    const uri = oscLinkService(scope)?.getLinkData?.(urlId)?.uri
    if (uri === undefined) {
      return initialOscLinkAtCell(scope, row, col) ?? UNAVAILABLE_OSC_TARGET
    }
    return resolveTerminalOscLinkTarget(uri) ?? UNAVAILABLE_OSC_TARGET
  } catch {
    return UNAVAILABLE_OSC_TARGET
  }
}

function initialOscLinkAtCell(scope: TerminalDocumentScope, row: number, col: number) {
  for (let i = 0; i < scope.initialOscLinks.length; i++) {
    const link = scope.initialOscLinks[i]
    if (!link || typeof link.uri !== 'string') {
      continue
    }
    if (link.row < scope.initialOscLinkRowOffset) {
      continue
    }
    const shiftedRow = link.row - scope.initialOscLinkRowOffset
    if (
      shiftedRow === row &&
      col >= link.startCol &&
      col < link.endCol &&
      initialOscLinkTextStillMatches(scope, link, shiftedRow)
    ) {
      return resolveTerminalOscLinkTarget(link.uri) ?? UNAVAILABLE_OSC_TARGET
    }
  }
  return null
}

export function captureInitialOscLinkTexts(scope: TerminalDocumentScope) {
  if (!Array.isArray(scope.initialOscLinks)) {
    return
  }
  for (let i = 0; i < scope.initialOscLinks.length; i++) {
    const link = scope.initialOscLinks[i]
    if (!link || typeof link.text === 'string') {
      continue
    }
    link.text = initialOscLinkTextAtRow(scope, link, link.row)
  }
}

export function initialOscLinkTextStillMatches(
  scope: TerminalDocumentScope,
  link: TerminalInitialOscLink,
  row: number
) {
  if (typeof link.text !== 'string') {
    return false
  }
  return link.text.length > 0 && initialOscLinkTextAtRow(scope, link, row) === link.text
}

export function initialOscLinkTextAtRow(
  scope: TerminalDocumentScope,
  link: TerminalInitialOscLink,
  row: number
) {
  try {
    const lineText = getLineText(scope, row)
    const start = cellColToStringIndex(scope, row, link.startCol)
    const end = cellColToStringIndex(scope, row, link.endCol)
    return lineText.slice(start, end)
  } catch {
    return ''
  }
}

export function oscLinkIdAtCell(line: TerminalDocumentLine, col: number) {
  try {
    const bufCell = line.getCell!(col)
    return bufCell && bufCell.extended && bufCell.extended.urlId ? bufCell.extended.urlId : 0
  } catch {
    return 0
  }
}
