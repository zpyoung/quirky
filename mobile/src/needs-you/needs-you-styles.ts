import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

/** Phone touch targets: a control is at least this tall. */
export const TOUCH_TARGET = 44

export const needsYouStyles = themedStyleSheet(() => ({
  content: { paddingBottom: spacing.xl },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm
  },
  sectionTitle: {
    flex: 1,
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.5
  },
  sectionCount: { fontSize: typography.metaSize, color: colors.textMuted },
  textButton: {
    minHeight: TOUCH_TARGET,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm
  },
  textButtonLabel: { fontSize: typography.bodySize, color: colors.accent },

  strip: {
    flexDirection: 'row',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  },
  stripFocused: {
    backgroundColor: colors.bgPanel,
    borderLeftWidth: 3,
    borderLeftColor: colors.accent
  },
  stripEnded: { opacity: 0.7 },
  wait: {
    width: 36,
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.statusAmber,
    paddingTop: 2
  },
  stripBody: { flex: 1, gap: spacing.sm },
  originRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  origin: { fontSize: typography.metaSize, color: colors.textSecondary },
  hostChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 1,
    borderRadius: radii.composer,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  hostChipLabel: { fontSize: typography.metaSize, color: colors.textMuted },
  title: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textPrimary },
  command: {
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    color: colors.textPrimary,
    padding: spacing.sm,
    borderRadius: radii.row,
    backgroundColor: colors.bgRaised
  },
  detailText: { fontSize: typography.bodySize, color: colors.textSecondary },
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.composer,
    borderWidth: 1,
    borderColor: colors.statusRed
  },
  badgeLabel: { fontSize: typography.metaSize, fontWeight: '600', color: colors.statusRed },
  heldTag: { fontSize: typography.metaSize, color: colors.textMuted },

  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  controls: { gap: spacing.sm },
  button: {
    minHeight: TOUCH_TARGET,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  buttonPrimary: { borderColor: colors.accent },
  buttonDestructive: { borderColor: colors.statusRed, backgroundColor: colors.statusRed },
  buttonPressed: { opacity: 0.7 },
  buttonDisabled: { opacity: 0.5 },
  buttonLabel: { fontSize: typography.bodySize, color: colors.textPrimary },
  buttonLabelDestructive: {
    fontSize: typography.bodySize,
    fontWeight: '600',
    color: colors.bgBase
  },
  textAnswer: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  textInput: {
    flex: 1,
    minHeight: TOUCH_TARGET,
    paddingHorizontal: spacing.md,
    borderRadius: radii.input,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    fontSize: typography.bodySize,
    color: colors.textPrimary
  },
  message: { fontSize: typography.metaSize, color: colors.textSecondary },
  error: { fontSize: typography.metaSize, color: colors.statusRed },

  update: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  },
  updateText: { flex: 1, gap: 2 },

  banner: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radii.row,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  bannerNoContact: { borderColor: colors.statusAmber },
  bannerText: { fontSize: typography.metaSize, color: colors.textSecondary },

  empty: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingTop: 96
  },
  emptyTitle: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textPrimary },
  emptyText: { fontSize: typography.metaSize, color: colors.textSecondary, textAlign: 'center' },

  detail: { padding: spacing.lg, gap: spacing.md },
  detailHeading: { fontSize: typography.titleSize, fontWeight: '600', color: colors.textPrimary },
  detailLabel: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.5
  },
  back: { minHeight: TOUCH_TARGET, justifyContent: 'center', alignSelf: 'flex-start' }
}))
