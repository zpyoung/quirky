import { StyleSheet } from 'react-native'
import type {
  IssueCancelReason,
  IssueKind,
  IssuePriority,
  IssueStatus
} from '../../../src/shared/issues/issue-types'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

export const issueStatusLabels: Record<IssueStatus, string> = {
  triage: 'Triage',
  backlog: 'Backlog',
  todo: 'Todo',
  in_progress: 'In progress',
  done: 'Done',
  canceled: 'Canceled'
}

export const issueKindLabels: Record<IssueKind, string> = {
  bug: 'Bug',
  task: 'Task',
  test_gap: 'Test gap',
  idea: 'Idea'
}

export const issuePriorityLabels: Record<IssuePriority, string> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  none: 'No priority'
}

export const issueCancelReasonLabels: Record<IssueCancelReason, string> = {
  wont_do: 'Won’t do',
  duplicate: 'Duplicate',
  already_fixed: 'Already fixed',
  cannot_reproduce: 'Cannot reproduce'
}

export const issueStyles = themedStyleSheet(() => ({
  screen: { flex: 1, backgroundColor: colors.bgBase },
  fill: { flex: 1 },
  header: {
    minHeight: 48,
    paddingHorizontal: spacing.sm,
    flexDirection: 'row',
    gap: spacing.sm,
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  heading: {
    flex: 1,
    fontSize: typography.titleSize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  title: {
    flexShrink: 1,
    fontSize: typography.bodySize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  text: { fontSize: typography.bodySize, color: colors.textPrimary },
  meta: { fontSize: typography.metaSize, color: colors.textSecondary },
  section: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textSecondary },
  iconButton: { height: 44, width: 44, alignItems: 'center', justifyContent: 'center' },
  button: {
    minHeight: 40,
    maxWidth: '52%',
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    borderRadius: radii.button,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  primaryButton: { backgroundColor: colors.accent },
  primaryButtonText: { color: colors.onAccent, fontSize: typography.bodySize, fontWeight: '600' },
  buttonText: { color: colors.textPrimary, fontSize: typography.bodySize, flexShrink: 1 },
  quietButton: { opacity: 0.55 },
  pressed: { backgroundColor: colors.bgRaised },
  scopeButton: {
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'space-between',
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  toolbar: { padding: spacing.md, gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  row: {
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  content: { gap: spacing.md, padding: spacing.lg },
  card: {
    gap: spacing.sm,
    padding: spacing.md,
    backgroundColor: colors.bgPanel,
    borderRadius: radii.card
  },
  attachmentImage: { width: '100%', aspectRatio: 4 / 3, borderRadius: radii.card },
  empty: { padding: spacing.lg, color: colors.textMuted, fontSize: typography.bodySize },
  error: { padding: spacing.md, color: colors.statusRed, fontSize: typography.bodySize },
  input: {
    color: colors.textPrimary,
    backgroundColor: colors.bgPanel,
    borderColor: colors.borderSubtle,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.input,
    minHeight: 44,
    padding: spacing.md,
    fontSize: typography.bodySize
  },
  notes: { minHeight: 88, textAlignVertical: 'top' }
}))
