import {
  cssColorToOscRgb,
  terminalOscColorQueryReplies,
  type TerminalOscColorQueryReplyColors
} from './terminal-osc-color-reply'
import { normalizeColorQueryReplyColors } from './pty-owner-color-query-colors'
import {
  terminalViewColorQueryReplyColors,
  validateTerminalViewAttributes,
  type TerminalViewAttributes
} from './terminal-view-attributes'

export type PtyStartupIngressIntent = {
  colors: TerminalOscColorQueryReplyColors
  launcherColors?: TerminalOscColorQueryReplyColors
  launcherAttributes?: TerminalViewAttributes
  kittyKeyboardProtocol?: boolean
  deadlineMs: number
}

export const PTY_STARTUP_INGRESS_VERSION = 2

export function parsePtyStartupIngressIntent(value: unknown): PtyStartupIngressIntent | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const kittyKeyboardProtocol =
    'kittyKeyboardProtocol' in value && value.kittyKeyboardProtocol === true
  const colors = 'colors' in value ? value.colors : undefined
  const normalizedColors = {
    ...(colors &&
    typeof colors === 'object' &&
    'foreground' in colors &&
    typeof colors.foreground === 'string'
      ? { foreground: colors.foreground }
      : {}),
    ...(colors &&
    typeof colors === 'object' &&
    'background' in colors &&
    typeof colors.background === 'string'
      ? { background: colors.background }
      : {})
  }
  const launcherColors = normalizeColorQueryReplyColors(
    'launcherColors' in value ? value.launcherColors : undefined
  )
  const launcherAttributes = launcherColors
    ? matchingLauncherViewAttributes(
        launcherColors,
        'launcherAttributes' in value ? value.launcherAttributes : undefined
      )
    : null
  const deadlineMs = 'deadlineMs' in value ? value.deadlineMs : undefined
  if (
    (!kittyKeyboardProtocol &&
      !launcherColors &&
      !terminalOscColorQueryReplies(normalizedColors, [10, 11])) ||
    typeof deadlineMs !== 'number' ||
    !Number.isFinite(deadlineMs) ||
    deadlineMs < 0 ||
    deadlineMs > 30_000
  ) {
    return undefined
  }
  return {
    colors: normalizedColors,
    ...(launcherColors ? { launcherColors } : {}),
    ...(launcherAttributes ? { launcherAttributes } : {}),
    ...(kittyKeyboardProtocol ? { kittyKeyboardProtocol: true } : {}),
    deadlineMs
  }
}

export function matchingLauncherViewAttributes(
  colors: TerminalOscColorQueryReplyColors,
  value: unknown
): TerminalViewAttributes | null {
  const attributes = validateTerminalViewAttributes(value)
  if (!attributes) {
    return null
  }
  const expected = terminalViewColorQueryReplyColors(attributes)
  return cssColorToOscRgb(colors.foreground) === cssColorToOscRgb(expected.foreground) &&
    cssColorToOscRgb(colors.background) === cssColorToOscRgb(expected.background)
    ? attributes
    : null
}
