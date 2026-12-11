import type { ParsedFileLinkLocation } from '../../../../src/shared/file-link-location'
import type { TerminalLinkBuffer } from '../../../../src/shared/terminal-link-buffer'
import {
  findTerminalFileLinksAtBufferPosition,
  findTerminalHttpLinkAtBufferPosition,
  type TerminalLinkBufferPosition
} from '../../../../src/renderer/src/components/terminal-pane/terminal-link-buffer-hit-testing'

import { MAX_TERMINAL_FILE_TAP_CANDIDATES } from '../terminal-webview-contract'

type PrintedTerminalLink =
  | { kind: 'url'; url: string }
  | { kind: 'files'; candidates: ParsedFileLinkLocation[] }

export function findPrintedTerminalLink(
  buffer: TerminalLinkBuffer,
  position: TerminalLinkBufferPosition,
  columns: number
): PrintedTerminalLink | null {
  const url = findTerminalHttpLinkAtBufferPosition(buffer, position, columns)
  const paths = findTerminalFileLinksAtBufferPosition(buffer, position, columns)
  if (
    url &&
    !paths.links.some((path) => /[,;]/.test(path.logicalLine.text[path.startIndex - 1] ?? ''))
  ) {
    return { kind: 'url', url }
  }
  if (paths.links.length === 0 && paths.guesses.length === 0) {
    return url ? { kind: 'url', url } : null
  }
  const readings = paths.links
    .concat(paths.guesses)
    .sort((a, b) => b.pathText.length - a.pathText.length)
  const candidates: ParsedFileLinkLocation[] = []
  for (const { pathText, line, column } of readings) {
    if (
      !candidates.some(
        (path) => path.pathText === pathText && path.line === line && path.column === column
      )
    ) {
      candidates.push({ pathText, line, column })
      if (candidates.length === MAX_TERMINAL_FILE_TAP_CANDIDATES) {
        break
      }
    }
  }
  return { kind: 'files', candidates }
}
