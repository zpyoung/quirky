import { normalizeDesktopTerminalScrollbackRows } from '../../../src/shared/terminal-scrollback-policy'
import { TERMINAL_DEFAULT_WORD_SEPARATOR } from '../../../src/shared/terminal-word-separator'

export type MobileTerminalHostSettings = { scrollback: number; wordSeparator: string }

export const DEFAULT_MOBILE_TERMINAL_HOST_SETTINGS: MobileTerminalHostSettings = {
  scrollback: normalizeDesktopTerminalScrollbackRows(undefined),
  wordSeparator: TERMINAL_DEFAULT_WORD_SEPARATOR
}

export function mobileTerminalHostSettings(value: unknown): MobileTerminalHostSettings {
  if (!value || typeof value !== 'object') {
    return DEFAULT_MOBILE_TERMINAL_HOST_SETTINGS
  }
  return {
    scrollback: Math.min(
      10_000,
      normalizeDesktopTerminalScrollbackRows(Reflect.get(value, 'terminalScrollbackRows'))
    ),
    wordSeparator:
      'terminalWordSeparator' in value && typeof value.terminalWordSeparator === 'string'
        ? value.terminalWordSeparator
        : TERMINAL_DEFAULT_WORD_SEPARATOR
  }
}

export const TERMINAL_FONT_FAMILIES = [
  'System',
  'Menlo',
  'Monaco',
  'Courier New',
  'Roboto Mono',
  'JetBrains Mono',
  'Fira Code',
  'Geist Mono'
] as const
export type TerminalFontFamily = (typeof TERMINAL_FONT_FAMILIES)[number]
export type TerminalFontStyle = {
  family: TerminalFontFamily
  lineHeight: number
  weight: 300 | 400 | 500 | 600
}

export const DEFAULT_TERMINAL_FONT_STYLE: TerminalFontStyle = {
  family: 'System',
  lineHeight: 1,
  weight: 400
}

export function normalizeTerminalFontStyle(value: unknown): TerminalFontStyle {
  if (!value || typeof value !== 'object') {
    return DEFAULT_TERMINAL_FONT_STYLE
  }
  const candidate = 'family' in value ? value.family : undefined
  const family = TERMINAL_FONT_FAMILIES.find((name) => name === candidate)
  const lineHeight =
    'lineHeight' in value &&
    typeof value.lineHeight === 'number' &&
    value.lineHeight >= 1 &&
    value.lineHeight <= 1.5
      ? value.lineHeight
      : 1
  const weight =
    'weight' in value && (value.weight === 300 || value.weight === 500 || value.weight === 600)
      ? value.weight
      : 400
  return { family: family ?? 'System', lineHeight, weight }
}
