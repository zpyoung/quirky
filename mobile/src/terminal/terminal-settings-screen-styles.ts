import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { settingsScreenStyles } from '../settings/settings-screen-styles'

export const terminalSettingsScreenStyles = themedStyleSheet(() => ({
  ...settingsScreenStyles(),
  fontPreview: {
    fontFamily: typography.monoFamily,
    padding: spacing.md,
    backgroundColor: colors.bgRaised,
    color: colors.textPrimary
  }
}))
