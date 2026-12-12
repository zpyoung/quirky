import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type {
  LedgerEntry,
  Severity,
  TaskRunRecord
} from '../../../src/shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineRun,
  StageRunState
} from '../../../src/shared/fork-workstreams/workstream-pipeline-types'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

export type StageProgressSheetProps = {
  visible: boolean
  stageName: string
  stageId: string
  state: StageRunState
  ledger: readonly LedgerEntry[]
  onClose: () => void
}

type TaskBucket = 'merged' | 'running' | 'held' | 'stopped' | 'pending'

const SEVERITY_RANK: Record<Severity, number> = { CRITICAL: 3, HIGH: 2, MEDIUM: 1, LOW: 0 }

const BUCKET_ORDER = ['merged', 'running', 'held', 'stopped'] as const

function taskBucket(record: TaskRunRecord | undefined): TaskBucket {
  if (record === undefined) {
    return 'pending'
  }
  if (record.status === 'accepted' && record.heldBy.length > 0) {
    return 'held'
  }
  if (record.status === 'merged' || record.status === 'running' || record.status === 'stopped') {
    return record.status
  }
  return 'pending'
}

function bucketColor(bucket: TaskBucket): string {
  switch (bucket) {
    case 'running':
      return colors.statusBlue
    case 'held':
      return colors.statusAmber
    case 'stopped':
      return colors.statusRed
    case 'merged':
      return colors.statusGreen
    case 'pending':
      return colors.textMuted
  }
}

function effectiveSeverity(entry: LedgerEntry): Severity {
  return entry.ruling?.effectiveSeverity ?? entry.finding.severity
}

function rulingLabel(entry: LedgerEntry): string {
  if (entry.ruling === null) {
    return 'awaiting ruling'
  }
  return entry.ruling.decision === 'accept' ? 'accepted' : 'rejected'
}

/** "5 merged · 2 running" for a task-graph stage, zero buckets omitted; null when nothing counts. */
export function taskCountLine(state: StageRunState): string | null {
  if (!state.taskGraph) {
    return null
  }
  const { tasks, records } = state.taskGraph
  const counts = new Map<TaskBucket, number>()
  for (const task of tasks) {
    const bucket = taskBucket(records[task.id])
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1)
  }
  const parts = BUCKET_ORDER.flatMap((bucket) => {
    const count = counts.get(bucket) ?? 0
    return count > 0 ? [`${count} ${bucket}`] : []
  })
  return parts.length > 0 ? parts.join(' · ') : null
}

/** "N of M lenses reported" for the latest review round; null before any round. */
export function lensCountLine(state: StageRunState): string | null {
  const rounds = state.review?.rounds ?? []
  const round = rounds[rounds.length - 1]
  if (!round) {
    return null
  }
  const lenses = Object.values(round.lenses)
  const reported = lenses.filter((lens) => lens.status === 'reported').length
  return `${reported} of ${lenses.length} lenses reported`
}

/** "2 CRITICAL open": the accepted findings at the highest HIGH-or-worse severity; null if none. */
export function openSevereLine(ledger: readonly LedgerEntry[], stageId: string): string | null {
  let top: Severity | null = null
  let count = 0
  for (const entry of ledger) {
    const severity = effectiveSeverity(entry)
    if (
      entry.stageId !== stageId ||
      entry.ruling?.decision !== 'accept' ||
      SEVERITY_RANK[severity] < SEVERITY_RANK.HIGH
    ) {
      continue
    }
    if (top === null || SEVERITY_RANK[severity] > SEVERITY_RANK[top]) {
      top = severity
      count = 1
    } else if (severity === top) {
      count += 1
    }
  }
  return top === null ? null : `${count} ${top} open`
}

/** The current stage when it is a task-graph or review stage, else null. */
export function currentProgressStage(
  pipelineRun: PipelineRun | null
): { stageId: string; stageName: string; state: StageRunState } | null {
  if (pipelineRun === null || pipelineRun.currentStageId === null) {
    return null
  }
  const stageId = pipelineRun.currentStageId
  const state = pipelineRun.stages[stageId]
  const stage = pipelineRun.definition.stages.find(({ id }) => id === stageId)
  if (!state || !stage || (!state.taskGraph && !state.review)) {
    return null
  }
  return { stageId, stageName: stage.name, state }
}

/**
 * Read-only sheet of a task-graph stage's tasks or a review stage's findings digest.
 * Uses RN Modal directly like StageHandoffSheet, so the dashboard keeps reanimated out of its graph.
 */
export function StageProgressSheet({
  visible,
  stageName,
  stageId,
  state,
  ledger,
  onClose
}: StageProgressSheetProps) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()

  if (!visible) {
    return null
  }

  const stageEntries = ledger.filter((entry) => entry.stageId === stageId)
  const lensLine = lensCountLine(state)

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.anchor}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss stage progress"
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
              <Text style={styles.kicker}>Progress</Text>
              <Text style={styles.title} numberOfLines={1}>
                {stageName}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close stage progress"
              hitSlop={12}
              style={({ pressed }) => pressed && styles.pressed}
              onPress={onClose}
            >
              <Text style={styles.closeLabel}>Done</Text>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.body}>
            {state.taskGraph ? (
              <>
                {state.taskGraph.tasks.map((task) => {
                  const bucket = taskBucket(state.taskGraph?.records[task.id])
                  return (
                    <View key={task.id} style={styles.row}>
                      <Text style={styles.rowTitle} numberOfLines={2}>
                        {task.title}
                      </Text>
                      <View style={[styles.badge, { borderColor: bucketColor(bucket) }]}>
                        <Text style={[styles.badgeLabel, { color: bucketColor(bucket) }]}>
                          {bucket}
                        </Text>
                      </View>
                    </View>
                  )
                })}
                <Text style={styles.footnote}>Read-only. Edit the graph on desktop.</Text>
              </>
            ) : null}
            {state.review ? (
              <>
                <Text style={styles.lensLine}>{lensLine ?? 'No lens round yet'}</Text>
                {stageEntries.map((entry) => (
                  <View key={entry.finding.id} style={styles.row}>
                    <Text style={styles.rowTitle} numberOfLines={2}>
                      {`${entry.finding.id} · ${effectiveSeverity(entry)}`}
                    </Text>
                    <Text style={styles.rulingLabel}>{rulingLabel(entry)}</Text>
                  </View>
                ))}
                <Text style={styles.footnote}>Veto rulings on desktop.</Text>
              </>
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

const styles = themedStyleSheet(() => ({
  anchor: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.5)' },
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
  headerText: { flex: 1, minWidth: 0, gap: 2 },
  kicker: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.5
  },
  title: { fontSize: typography.titleSize, fontWeight: '600', color: colors.textPrimary },
  pressed: { opacity: 0.7 },
  closeLabel: { fontSize: typography.bodySize, fontWeight: '600', color: colors.accent },
  body: { padding: spacing.lg, gap: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm
  },
  rowTitle: { flex: 1, fontSize: typography.bodySize, color: colors.textPrimary },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.composer,
    borderWidth: 1
  },
  badgeLabel: { fontSize: typography.metaSize, fontWeight: '600' },
  rulingLabel: { fontSize: typography.metaSize, color: colors.textSecondary },
  lensLine: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textPrimary },
  footnote: { fontSize: typography.metaSize, color: colors.textMuted, marginTop: spacing.sm }
}))
