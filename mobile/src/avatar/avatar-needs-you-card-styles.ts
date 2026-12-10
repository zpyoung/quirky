import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

/** The look shared by every card in the Avatar tab's one-at-a-time queue. */
export const needsYouCardStyles = themedStyleSheet(() => ({
  card: {
    marginHorizontal: spacing.lg,
    marginVertical: spacing.md,
    padding: spacing.md,
    gap: spacing.sm,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  cardKicker: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.5
  },
  question: {
    fontSize: typography.bodySize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  holdText: { fontSize: typography.bodySize, color: colors.textPrimary },
  context: { fontSize: typography.metaSize, color: colors.textSecondary },
  options: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm
  },
  option: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  optionPressed: { borderColor: colors.accent },
  optionDisabled: { opacity: 0.5 },
  optionLabel: { fontSize: typography.bodySize, color: colors.textPrimary },
  textAnswer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  textInput: {
    flex: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.input,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    fontSize: typography.bodySize,
    color: colors.textPrimary
  },
  error: { fontSize: typography.metaSize, color: colors.statusRed },
  next: { alignSelf: 'flex-start', paddingVertical: spacing.xs },
  nextLabel: { fontSize: typography.bodySize, color: colors.accent }
}))
