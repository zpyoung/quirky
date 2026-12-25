import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

export const resourceViewStyles = themedStyleSheet(() => ({
  page: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md
  },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  icon: { color: colors.textSecondary },
  title: {
    flex: 1,
    fontSize: typography.bodySize,
    color: colors.textPrimary,
    fontWeight: '600'
  },
  content: { padding: spacing.lg, gap: spacing.md },
  entry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    padding: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel
  },
  pressed: { opacity: 0.7 },
  entryText: { flex: 1, gap: spacing.xs },
  group: { gap: spacing.sm },
  text: { fontSize: typography.bodySize, color: colors.textPrimary },
  secondary: { fontSize: typography.metaSize, color: colors.textSecondary },
  warning: { fontSize: typography.metaSize, color: colors.statusAmber }
}))
