import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { settingsScreenStyles } from './settings-screen-styles'

export const voiceSettingsStyles = themedStyleSheet(() => ({
  ...settingsScreenStyles(),
  loading: { paddingVertical: spacing.xl, alignItems: 'center' },
  disabled: { opacity: 0.5 },
  errorText: {
    fontSize: typography.bodySize,
    color: colors.statusRed,
    padding: spacing.md
  },
  drawerTitle: {
    fontSize: typography.bodySize,
    fontWeight: '700',
    color: colors.textPrimary,
    paddingHorizontal: spacing.md + 2,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs
  },
  error: { color: colors.statusRed, fontSize: typography.metaSize, marginTop: spacing.md }
}))
