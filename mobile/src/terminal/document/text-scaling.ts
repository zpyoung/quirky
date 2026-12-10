import { getCellHeight, getCellWidth } from './cell-metrics'
import { elementInRoot } from './document-host-seams'
import {
  MAX_TERMINAL_FONT_POINTS,
  MIN_TERMINAL_FONT_POINTS,
  TERMINAL_BASE_FONT_POINTS
} from '../terminal-text-scales'
import type { TerminalDocumentScope } from './document-scope'
import { scheduleDocumentFrame } from './document-frame-registry'
import { applyFitScale } from './fit-scale'
import { fitDimensionsFromCell } from '../terminal-grid-fit'

// Why: init() flips ready false on every re-init (live width reflow included)
// while the old surface stays visible; a document-scoped latch drives the
// fatal/non-fatal decision so a transient reflow cannot blank a live terminal.

// Why: userScale is transient pinch zoom (CSS) for smooth feedback DURING a
// gesture only; it resets to 1 on release. The persistent "text size" is the
// real xterm fontSize (currentTextScale × BASE_FONT_PX), so changing it
// reflows the grid: a bigger cell means fewer columns fit, and RN re-measures
// and resizes the PTY (terminal.updateViewport) so the shell rewraps to the
// new width. A finished pinch snaps to whole points and reports it to RN.

export const MIN_TEXT_SCALE = MIN_TERMINAL_FONT_POINTS / TERMINAL_BASE_FONT_POINTS
export const MAX_TEXT_SCALE = MAX_TERMINAL_FONT_POINTS / TERMINAL_BASE_FONT_POINTS

export function fontPxForScale(scale: number) {
  return Math.max(MIN_TERMINAL_FONT_POINTS, Math.round(TERMINAL_BASE_FONT_POINTS * scale))
}
export function isIOSWebView() {
  if (/iP(ad|hone|od)/.test(navigator.userAgent)) {
    return true
  }
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
}
// Why: iOS WebKit does not reliably resolve "SF Mono" by CSS family name and can
// fall to a non-monospace face; lead with the ui-monospace generic to avoid that.
const TERMINAL_FONT_FALLBACKS =
  '"Menlo", "Monaco", "Cascadia Mono", "Consolas", "DejaVu Sans Mono", "Liberation Mono", "Quirky Nerd Font Symbols", "Symbols Nerd Font Mono", monospace'

// Why: change the real font size, then resize the grid to fit the viewport at
// the new cell metrics so the text shows at its true size immediately. RN's
// refit (measure → updateViewport) then makes the server reflow the PTY to the
// same column count so the shell rewraps. cell metrics update on the frame
// after fontSize changes, so the resize/fit is deferred one rAF.
export function applyTextScale(scope: TerminalDocumentScope, scale: number) {
  scope.currentTextScale = scale
  if (!scope.term) {
    return
  }
  const px = fontPxForScale(scale)
  if (scope.term.options.fontSize === px) {
    // Why: a pinch moved the drawn pitch; the fit commit is the one site that reports it.
    applyFitScale(scope, 'text-scale')
    return
  }
  scope.term.options.fontSize = px
  // Ruling 21: the generation this frame was scheduled under. `scope.term` alone is not enough —
  // a mount that came and went leaves a live terminal here, and this would resize that one.
  const gen = scope.terminalGeneration
  scheduleDocumentFrame(scope, function () {
    if (!scope.term || gen !== scope.terminalGeneration) {
      return
    }
    const cellW = getCellWidth(scope)
    const cellH = getCellHeight(scope)
    // Why: fit the frame React Native laid out, by the same formula; init and measure give it. Before
    // either, the pre-ready terminal stays hidden until the first init, which applies the font and resizes.
    const frame = scope.hostFrame
    if (!frame) {
      return
    }
    if (cellW > 0 && cellH > 0) {
      const fit = fitDimensionsFromCell(
        { cellWidth: cellW, cellHeight: cellH },
        frame.width,
        frame.height
      )
      if (!fit) {
        // Why: too narrow to resize the grid, but the fit still tracks the new cell size; hidden hosts hold it.
        applyFitScale(scope, 'text-scale')
        return
      }
      scope.term.resize(fit.cols, fit.rows)
    }
    applyFitScale(scope, 'text-scale')
  })
}

export function startTextScaling(scope: TerminalDocumentScope) {
  scope.currentTextScale = scope.start().textScale
  scope.scrollIndicator = elementInRoot(scope.root, 'scroll-indicator')
  scope.scrollThumb = elementInRoot(scope.root, 'scroll-thumb')
  scope.terminalFontFamily =
    (isIOSWebView() ? 'ui-monospace, ' : '"SF Mono", ') + TERMINAL_FONT_FALLBACKS
}
