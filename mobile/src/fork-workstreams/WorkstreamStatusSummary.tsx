import { Text, View } from 'react-native'
import type { PipelineRun } from '../../../src/shared/fork-workstreams/workstream-pipeline-types'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { PipelineStageStrip } from './StageHandoffSheet'
import {
  currentProgressStage,
  lensCountLine,
  openSevereLine,
  taskCountLine
} from './StageProgressSheet'
import type { StageHandoffSummary, WorkstreamEntry } from './use-workstreams'

export function WorkstreamStatusSummary({
  entry,
  needsYou,
  pipelineRun,
  handoff,
  onOpenHandoff
}: {
  entry: WorkstreamEntry
  needsYou: number
  pipelineRun: PipelineRun | null
  handoff: StageHandoffSummary | null
  onOpenHandoff: () => void
}) {
  useMobileColorScheme()
  const { rollup } = entry.summary
  const todosDone = entry.todos.filter((todo) => todo.state === 'done').length
  const tiles = [
    { label: 'need you', value: `${needsYou}`, needsYou: needsYou > 0 },
    { label: 'working', value: `${rollup.working}`, needsYou: false },
    { label: 'todos done', value: `${todosDone} / ${entry.todos.length}`, needsYou: false }
  ]
  const tilesStrip = (
    <View style={[styles.strip, pipelineRun !== null && styles.stripCompact]}>
      {tiles.map((tile) => (
        <View key={tile.label} style={styles.tile}>
          <Text style={[styles.tileValue, tile.needsYou && styles.needsYou]}>{tile.value}</Text>
          <Text style={styles.tileLabel}>{tile.label}</Text>
        </View>
      ))}
    </View>
  )
  if (pipelineRun === null) {
    return tilesStrip
  }
  const progressStage = currentProgressStage(pipelineRun)
  const progressLine =
    progressStage === null
      ? null
      : progressStage.state.taskGraph
        ? taskCountLine(progressStage.state)
        : [
            lensCountLine(progressStage.state),
            openSevereLine(entry.rulingsLedger ?? [], progressStage.stageId)
          ]
            .filter((part) => part !== null)
            .join(' · ')
  return (
    <View>
      {tilesStrip}
      {progressLine ? <Text style={styles.progressLine}>{progressLine}</Text> : null}
      <PipelineStageStrip
        pipelineRun={pipelineRun}
        handoff={handoff}
        onOpenHandoff={onOpenHandoff}
      />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  strip: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md
  },
  stripCompact: {
    marginBottom: spacing.sm
  },
  tile: {
    flex: 1,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  tileValue: {
    fontSize: typography.titleSize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  tileLabel: { fontSize: typography.metaSize, color: colors.textMuted },
  needsYou: { color: colors.statusAmber },
  progressLine: {
    fontSize: typography.metaSize,
    color: colors.textSecondary,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm
  }
}))
