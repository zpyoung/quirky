import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { ChevronRight, CircleCheck, CircleHelp } from 'lucide-react-native'
import type { WorkstreamRollup } from '../../../src/shared/fork-workstreams/workstream-types'
import { workstreamQuestionTotal } from '../../../src/shared/fork-workstreams/workstream-questions'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { opensLiaisonDashboard, type WorkstreamEntry } from './use-workstreams'

/** Hosts that predate question indicators send no `questions`; their count is the plain roll-up. */
function needsYouOfRollup(rollup: WorkstreamRollup): number {
  return rollup.questions
    ? workstreamQuestionTotal(rollup.needsYou, rollup.questions)
    : rollup.needsYou
}

export type WorkstreamPhase = 'needs-you' | 'working' | 'done' | 'idle'

/** The phase a roll-up (or a single member) reads as; needing you outranks everything. */
export function phaseOfRollup(rollup: WorkstreamRollup): WorkstreamPhase {
  if (needsYouOfRollup(rollup) > 0) {
    return 'needs-you'
  }
  if (rollup.working > 0) {
    return 'working'
  }
  return rollup.done > 0 ? 'done' : 'idle'
}

export function WorkstreamStatusGlyph({
  phase,
  size = 16
}: {
  phase: WorkstreamPhase
  size?: number
}) {
  useMobileColorScheme()
  switch (phase) {
    case 'needs-you':
      return <CircleHelp size={size} color={colors.statusAmber} />
    case 'working':
      return <ActivityIndicator size="small" color={colors.accent} style={styles.spinner} />
    case 'done':
      return <CircleCheck size={size} color={colors.statusGreen} />
    case 'idle':
      return <View style={styles.idleDot} />
  }
}

function rollupLine(rollup: WorkstreamRollup): { text: string; needsYou: boolean }[] {
  const needsYou = needsYouOfRollup(rollup)
  return [
    { text: `${needsYou} needs you`, needsYou: needsYou > 0 },
    { text: `${rollup.working} working`, needsYou: false },
    { text: `${rollup.done} done`, needsYou: false }
  ]
}

/**
 * The Workstreams section at the top of a host's workspace list; nothing when there are none. A row
 * opens the liaison dashboard when the host has the liaison on for it and the caller can route
 * there; every other row opens the workstream's home session.
 */
export function WorkstreamListSection({
  entries,
  onOpen,
  onOpenDashboard
}: {
  entries: readonly WorkstreamEntry[]
  onOpen: (entry: WorkstreamEntry) => void
  onOpenDashboard?: (entry: WorkstreamEntry) => void
}) {
  useMobileColorScheme()
  if (entries.length === 0) {
    return null
  }
  return (
    <View>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Workstreams</Text>
        <Text style={styles.headerCount}>{entries.length}</Text>
      </View>
      {entries.map((entry) => {
        const { summary } = entry
        return (
          <Pressable
            key={summary.id}
            accessibilityRole="button"
            accessibilityLabel={`Open workstream ${summary.name}`}
            style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
            onPress={() =>
              onOpenDashboard && opensLiaisonDashboard(entry)
                ? onOpenDashboard(entry)
                : onOpen(entry)
            }
          >
            <View style={styles.glyph}>
              <WorkstreamStatusGlyph phase={phaseOfRollup(summary.rollup)} />
            </View>
            <View style={styles.body}>
              <Text style={styles.name} numberOfLines={1}>
                {summary.name}
              </Text>
              <Text style={styles.subLine} numberOfLines={1}>
                {rollupLine(summary.rollup).map((part, index) => (
                  <Text key={part.text} style={part.needsYou ? styles.needsYou : undefined}>
                    {index > 0 ? ' · ' : ''}
                    {part.text}
                  </Text>
                ))}
              </Text>
            </View>
            <ChevronRight size={16} color={colors.textMuted} />
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs
  },
  headerTitle: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.5
  },
  headerCount: {
    fontSize: 11,
    color: colors.textMuted,
    marginLeft: spacing.xs
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  cardPressed: {
    backgroundColor: colors.bgRaised
  },
  glyph: {
    width: 20,
    alignItems: 'center'
  },
  body: {
    flex: 1
  },
  name: {
    fontSize: typography.bodySize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  subLine: {
    marginTop: 2,
    fontSize: typography.metaSize,
    color: colors.textMuted
  },
  needsYou: {
    color: colors.statusAmber,
    fontWeight: '600'
  },
  spinner: {
    transform: [{ scale: 0.7 }]
  },
  idleDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.textMuted
  }
}))
