import type { NativeChatVisualTheme } from '../../../src/shared/native-chat-visual-shell'
import { PANEL_DESIGN_TOKEN_ALLOWLIST } from '../../../src/shared/plugins/plugin-panel-shell'
import { colors, getMobileColorScheme, paletteForScheme, radii } from '../theme/mobile-theme'

const warning = paletteForScheme('dark')

// Match desktop's chart tokens; getters so each document build reads the current scheme.
export const MOBILE_NATIVE_CHAT_VISUAL_THEME: NativeChatVisualTheme = {
  get colorScheme() {
    return getMobileColorScheme()
  },
  get tokens() {
    return {
      '--background': colors.bgBase,
      '--foreground': colors.textPrimary,
      '--card': colors.bgPanel,
      '--card-foreground': colors.textPrimary,
      '--popover': colors.bgRaised,
      '--popover-foreground': colors.textPrimary,
      '--primary': colors.accent,
      '--primary-foreground': colors.onAccent,
      '--secondary': colors.bgRaised,
      '--secondary-foreground': colors.textPrimary,
      '--muted': colors.bgRaised,
      '--muted-foreground': colors.textMuted,
      '--accent': colors.bgRaised,
      '--accent-foreground': colors.textPrimary,
      '--destructive': colors.statusRed,
      '--destructive-foreground': colors.onAccent,
      '--border': colors.borderSubtle,
      '--input': colors.borderSubtle,
      '--ring': colors.accent,
      '--warning-action': warning.statusAmber,
      '--warning-action-foreground': warning.bgBase,
      '--radius': `${radii.row}px`,
      '--chart-1': '#8ec5ff',
      '--chart-2': '#2b7fff',
      '--chart-3': '#155dfc',
      '--chart-4': '#1447e6',
      '--chart-5': '#193cb8',
      '--font-sans': '-apple-system, system-ui, Roboto, sans-serif',
      '--font-mono': 'Menlo, monospace'
    }
  }
}

export function mobilePluginPanelTheme() {
  const { colorScheme, tokens } = MOBILE_NATIVE_CHAT_VISUAL_THEME
  return {
    colorScheme,
    tokens: PANEL_DESIGN_TOKEN_ALLOWLIST.map((key) => `${key}:${tokens[key]};`).join('')
  }
}
