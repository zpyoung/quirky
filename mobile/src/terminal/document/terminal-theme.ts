import { paintBottomRowBackdrop } from './bottom-row-backdrop'
import { colors } from '../../theme/mobile-theme'
import type { TerminalDocumentScope, TerminalDocumentTheme } from './document-scope'
import { resolveTerminalMinimumContrastRatio } from '../../../../src/shared/terminal-contrast-correction'

/** The page background before a theme arrives, and the fallback when a theme omits one. */
const TERMINAL_BACKGROUND_FALLBACK = colors.terminalBg

/**
 * The theme payload the host publishes; an older host omits the contrast floor. The floor and mode
 * arrive unvalidated from a host of unknown version, so they are typed as the router types its
 * other wire fields and the shared resolver decides what is usable.
 */
export type TerminalDocumentThemeMessage =
  | { mode?: unknown; theme?: Record<string, string>; minimumContrastRatio?: unknown }
  | null
  | undefined

export function normalizeTerminalTheme(
  scope: TerminalDocumentScope,
  input: TerminalDocumentThemeMessage
) {
  const source =
    input && typeof input === 'object' && input.theme && typeof input.theme === 'object'
      ? input.theme
      : null
  if (!source) {
    return scope.defaultTheme
  }
  const next: Record<string, string> = {}
  const keys = Object.keys(scope.defaultTheme)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    if (typeof source[key] === 'string') {
      next[key] = source[key]
    }
  }
  return Object.assign({}, scope.defaultTheme, next)
}

/**
 * What `applyTerminalTheme` writes through. Both slots are written, so a target may arrive without
 * a theme; nothing else on the terminal is touched.
 */
export type TerminalDocumentThemeTarget = {
  options: { theme?: TerminalDocumentTheme; minimumContrastRatio: number }
}

export function applyTerminalTheme(
  scope: TerminalDocumentScope,
  input: TerminalDocumentThemeMessage,
  force = false
) {
  scope.terminalThemeInput = input
  const nextTheme = normalizeTerminalTheme(scope, input)
  const themeChanged = Object.keys(scope.defaultTheme).some(
    (key) => scope.terminalTheme[key] !== nextTheme[key]
  )
  scope.terminalTheme = nextTheme
  const background = scope.terminalTheme.background || TERMINAL_BACKGROUND_FALLBACK
  scope.paintDocumentBackground(background)
  const message = input && typeof input === 'object' ? input : null
  scope.terminalMinimumContrastRatio = resolveTerminalMinimumContrastRatio(
    background,
    message?.mode === 'light' ? 'light' : 'dark',
    message?.minimumContrastRatio
  )
  if (scope.term) {
    // Reassigning the theme resets live OSC palette changes; visibility recovery still repaints.
    if (force || themeChanged) {
      scope.term.options.theme = scope.terminalTheme
    }
    if (scope.term.options.minimumContrastRatio !== scope.terminalMinimumContrastRatio) {
      scope.term.options.minimumContrastRatio = scope.terminalMinimumContrastRatio
    }
  }
  paintBottomRowBackdrop(scope)
}
