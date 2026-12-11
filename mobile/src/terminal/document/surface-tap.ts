import type { TerminalDocumentScope } from './document-scope'
import { notify } from './host-notify'
import {
  buildMouseClickInput,
  getMouseTrackingMode,
  isClickMouseTrackingMode
} from './mouse-input-encoding'
import { oscLinkAtCell } from './osc-link-tap'
import { findPrintedTerminalLink } from './printed-terminal-links'
import { viewportToCell } from './viewport-cell'

export function notifyTerminalSurfaceTap(
  scope: TerminalDocumentScope,
  originX: number,
  originY: number,
  focusKeyboard: boolean
) {
  const cell = viewportToCell(scope, originX, originY)
  const tappedOscLink = cell && oscLinkAtCell(scope, cell.row, cell.col)
  if (tappedOscLink?.kind === 'file') {
    notify(scope, {
      type: 'terminal-file-tap',
      pathText: tappedOscLink.fileTap.pathText,
      line: tappedOscLink.fileTap.line,
      column: tappedOscLink.fileTap.column
    })
    return
  }
  if (tappedOscLink?.kind === 'url') {
    notify(scope, { type: 'open-url', url: tappedOscLink.url })
    return
  }
  // An unsupported OSC target does not make its visible label a printed link.
  if (scope.term && cell && !tappedOscLink) {
    const printed = findPrintedTerminalLink(
      scope.term.buffer.active,
      { x: cell.col + 1, y: cell.row + 1 },
      scope.term.cols
    )
    if (printed?.kind === 'url') {
      notify(scope, { type: 'open-url', url: printed.url })
      return
    }
    if (printed?.kind === 'files') {
      const [first, ...fallbacks] = printed.candidates
      if (first) {
        notify(scope, {
          type: 'terminal-file-tap',
          ...first,
          ...(fallbacks.length > 0 ? { fallbacks } : {})
        })
        return
      }
    }
  }
  const clickInput = buildMouseClickInput(scope, originX, originY)
  if (clickInput) {
    // A cursor-moving click must follow the live field's pending text.
    notify(scope, { type: 'terminal-input', bytes: clickInput, click: true })
    return
  }
  // A click with an unproven encoding reached no program, so it acts as a plain tap.
  if (
    focusKeyboard ||
    !isClickMouseTrackingMode(getMouseTrackingMode(scope)) ||
    !scope.mouseEncodingKnown
  ) {
    notify(scope, { type: 'terminal-tap' })
  }
}
