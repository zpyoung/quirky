import { Text, View } from 'react-native'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { WorkstreamEntry } from './use-workstreams'

export function WorkstreamStatusSummary({
  entry,
  needsYou
}: {
  entry: WorkstreamEntry
  needsYou: number
}) {
  useMobileColorScheme()
  const { rollup } = entry.summary
  const todosDone = entry.todos.filter((todo) => todo.state === 'done').length
  const tiles = [
    { label: 'need you', value: `${needsYou}`, needsYou: needsYou > 0 },
    { label: 'working', value: `${rollup.working}`, needsYou: false },
    { label: 'todos done', value: `${todosDone} / ${entry.todos.length}`, needsYou: false }
  ]
  return (
    <View style={styles.strip}>
      {tiles.map((tile) => (
        <View key={tile.label} style={styles.tile}>
          <Text style={[styles.tileValue, tile.needsYou && styles.needsYou]}>{tile.value}</Text>
          <Text style={styles.tileLabel}>{tile.label}</Text>
        </View>
      ))}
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
  needsYou: { color: colors.statusAmber }
}))
