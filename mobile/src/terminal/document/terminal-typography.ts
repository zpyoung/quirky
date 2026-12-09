import type { MobileTerminalHostSettings, TerminalFontStyle } from '../terminal-display-options'
import type { TerminalDocumentScope } from './document-scope'
import { scheduleDocumentFrame } from './document-frame-registry'
import { applyFitScale } from './fit-scale'

export function terminalTypographyOptions(scope: TerminalDocumentScope) {
  const { family, lineHeight, weight } = scope.terminalFontStyle
  const fontWeightBold: 500 | 600 | 700 = weight === 300 ? 500 : weight === 400 ? 600 : 700
  return {
    fontFamily: family === 'System' ? scope.terminalFontFamily : `"${family}", ${scope.terminalFontFamily}`,
    lineHeight,
    fontWeight: weight,
    fontWeightBold
  }
}

export function applyTerminalDisplayOptions(
  scope: TerminalDocumentScope,
  host: MobileTerminalHostSettings | undefined,
  font: TerminalFontStyle | undefined
): void {
  const priorFont = scope.terminalFontStyle
  if (host) {
    scope.terminalHostSettings = host
  }
  if (font) {
    scope.terminalFontStyle = font
  }
  const term = scope.term
  if (!term) {
    return
  }
  if (host) {
    term.options.wordSeparator = host.wordSeparator
    const buffer = term.buffer.active
    if (!scope.pendingTerm && buffer.viewportY === buffer.baseY) {
      term.options.scrollback = host.scrollback
    }
  }
  if (font && (priorFont.family !== font.family || priorFont.lineHeight !== font.lineHeight || priorFont.weight !== font.weight)) {
    Object.assign(term.options, terminalTypographyOptions(scope))
    const generation = scope.terminalGeneration
    scheduleDocumentFrame(scope, () => {
      if (scope.terminalGeneration === generation) {
        applyFitScale(scope, 'font-style')
      }
    })
  }
}
