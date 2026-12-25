import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

export const projectResourcesStyles = themedStyleSheet(() => ({
  section: { gap: spacing.md, marginTop: spacing.lg },
  heading: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textPrimary },
  text: { fontSize: typography.bodySize, color: colors.textPrimary },
  meta: { fontSize: typography.metaSize, color: colors.textSecondary },
  problem: { fontSize: typography.metaSize, color: colors.statusAmber },
  error: { fontSize: typography.metaSize, color: colors.statusRed },
  group: { gap: spacing.xs },
  rows: { backgroundColor: colors.bgPanel, borderRadius: radii.card },
  row: {
    minHeight: 44,
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  rowDivided: { borderTopWidth: 1, borderColor: colors.borderSubtle },
  rowPressed: { backgroundColor: colors.bgRaised },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }
}))
