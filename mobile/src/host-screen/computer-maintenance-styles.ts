import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

export const computerMaintenanceStyles = themedStyleSheet(() => ({
  section: {
    backgroundColor: colors.bgPanel,
    borderRadius: radii.card,
    padding: spacing.md,
    gap: spacing.sm,
    marginTop: spacing.md
  },
  heading: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textPrimary },
  secondary: { fontSize: typography.metaSize, color: colors.textSecondary },
  error: { fontSize: typography.metaSize, color: colors.statusRed },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  item: {
    borderTopWidth: 1,
    borderColor: colors.borderSubtle,
    gap: spacing.xs,
    paddingTop: spacing.sm
  },
  button: {
    minHeight: 40,
    justifyContent: 'center',
    alignSelf: 'flex-start',
    borderRadius: radii.button,
    backgroundColor: colors.bgRaised,
    paddingHorizontal: spacing.md
  },
  buttonLabel: { fontSize: typography.bodySize, color: colors.textPrimary },
  disabled: { opacity: 0.45 }
}))
