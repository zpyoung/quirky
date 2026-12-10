import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Decision } from '../../../src/shared/fork-workstreams/workstream-decision-types'
import type { PipelineRun } from '../../../src/shared/fork-workstreams/workstream-pipeline-types'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  formatStageStatus,
  stageDecisionBadgeLabel,
  type StageBadgeTone,
  type StageHandoffSummary
} from './use-workstreams'

export type StageHandoffSheetProps = {
  visible: boolean
  stageName: string
  handoffNote: string
  onClose: () => void
}

const stageToneColors = (): Record<Exclude<StageBadgeTone, 'muted'>, string> => ({
  amber: colors.statusAmber,
  green: colors.statusGreen,
  red: colors.statusRed,
  blue: colors.statusBlue
})

export function PipelineStageStrip({
  pipelineRun,
  handoff,
  onOpenHandoff
}: {
  pipelineRun: PipelineRun
  handoff: StageHandoffSummary | null
  onOpenHandoff: () => void
}) {
  useMobileColorScheme()
  const stageStatus = formatStageStatus(pipelineRun)
  return (
    <View style={styles.pipelineStrip} accessibilityLabel="Pipeline stage">
      <View style={styles.pipelineInfo}>
        <Text style={styles.pipelineStage} numberOfLines={1}>
          {stageStatus.text}
        </Text>
        <View
          style={[
            styles.stageBadge,
            stageStatus.tone !== 'muted' && { borderColor: stageToneColors()[stageStatus.tone] }
          ]}
        >
          <Text
            style={[
              styles.stageBadgeLabel,
              stageStatus.tone !== 'muted' && { color: stageToneColors()[stageStatus.tone] }
            ]}
          >
            {stageStatus.badge}
          </Text>
        </View>
      </View>
      {handoff !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Handoff note"
          style={({ pressed }) => [styles.handoffButton, pressed && styles.handoffButtonPressed]}
          onPress={onOpenHandoff}
        >
          <Text style={styles.handoffButtonLabel}>Handoff note</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

export function StageDecisionBadge({ decision }: { decision: Decision }) {
  useMobileColorScheme()
  const label = stageDecisionBadgeLabel(decision)
  if (label === null) {
    return null
  }
  const required = decision.floor === 'required-stage'
  return (
    <View style={[styles.decisionBadge, required && { borderColor: colors.statusAmber }]}>
      <Text style={[styles.decisionBadgeLabel, required && { color: colors.statusAmber }]}>
        {label}
      </Text>
    </View>
  )
}

/**
 * Scrollable read-only sheet displaying the latest non-skipped stage handoff note.
 * Uses RN Modal directly so WorkstreamDashboardScreen does not pull reanimated into its graph.
 */
export function StageHandoffSheet({
  visible,
  stageName,
  handoffNote,
  onClose
}: StageHandoffSheetProps) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()

  if (!visible) {
    return null
  }

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.anchor}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss handoff note"
          style={styles.backdrop}
          onPress={onClose}
        />
        <View
          style={[
            styles.sheet,
            {
              paddingBottom: insets.bottom + spacing.md,
              paddingLeft: insets.left,
              paddingRight: insets.right
            }
          ]}
        >
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.kicker}>Handoff note</Text>
              <Text style={styles.title} numberOfLines={1}>
                {stageName}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close handoff note"
              hitSlop={12}
              style={({ pressed }) => [styles.closeButton, pressed && styles.closeButtonPressed]}
              onPress={onClose}
            >
              <Text style={styles.closeLabel}>Done</Text>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Text selectable style={styles.note}>
              {handoffNote}
            </Text>
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

const styles = themedStyleSheet(() => ({
  pipelineStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  pipelineInfo: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs
  },
  pipelineStage: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textPrimary,
    flexShrink: 1
  },
  stageBadge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.composer,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  stageBadgeLabel: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textSecondary
  },
  handoffButton: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  handoffButtonPressed: {
    borderColor: colors.accent
  },
  handoffButtonLabel: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.accent
  },
  decisionBadge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.composer,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  decisionBadgeLabel: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textSecondary
  },
  anchor: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.5)'
  },
  sheet: {
    maxHeight: '75%',
    backgroundColor: colors.bgBase,
    borderTopLeftRadius: radii.card,
    borderTopRightRadius: radii.card,
    borderTopWidth: 1,
    borderColor: colors.borderSubtle,
    overflow: 'hidden'
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  headerText: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  kicker: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.5
  },
  title: {
    fontSize: typography.titleSize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  closeButton: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs
  },
  closeButtonPressed: {
    opacity: 0.7
  },
  closeLabel: {
    fontSize: typography.bodySize,
    fontWeight: '600',
    color: colors.accent
  },
  body: {
    padding: spacing.lg
  },
  note: {
    fontSize: typography.bodySize,
    lineHeight: 20,
    color: colors.textPrimary
  }
}))
