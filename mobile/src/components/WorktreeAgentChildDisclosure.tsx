import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { AgentDotState } from '../worktree/agent-row-display'
import { AgentStateDot } from './AgentStateDot'
import { AGENT_ROW_INDENT_PER_DEPTH } from './WorktreeAgentRow'

// Grow the 14 pt controls toward 44 pt downward only: later siblings win hit tests, so top slop would steal taps from the row above.
const CHILD_TOGGLE_HIT_SLOP = { top: 0, bottom: 15, left: 8, right: 8 } as const
const IDLE_GROUP_HIT_SLOP = { top: 0, bottom: 15 } as const

type ChildToggleProps = {
  count: number
  expanded: boolean
  // Shown beside the collapsed count so hidden sub-agent work stays visible.
  signalState?: AgentDotState
  onToggle: () => void
}

export function WorktreeAgentChildToggle({
  count,
  expanded,
  signalState,
  onToggle
}: ChildToggleProps) {
  useMobileColorScheme()
  const unit = count === 1 ? 'child agent' : 'child agents'
  const label = `${expanded ? 'Hide' : 'Show'} ${count} ${unit}`
  return (
    <Pressable
      style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}
      hitSlop={CHILD_TOGGLE_HIT_SLOP}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded }}
      onPress={(event) => {
        event.stopPropagation()
        onToggle()
      }}
    >
      {expanded ? null : (
        <>
          {signalState ? <AgentStateDot state={signalState} /> : null}
          <Text style={styles.count}>+{count}</Text>
        </>
      )}
      {expanded ? (
        <ChevronDown size={12} color={colors.textMuted} />
      ) : (
        <ChevronRight size={12} color={colors.textMuted} />
      )}
    </Pressable>
  )
}

type IdleGroupProps = {
  count: number
  depth: number
  expanded: boolean
  onToggle: () => void
}

/** Idle children fold behind one quiet row so held-but-idle sub-agents don't crowd live work. */
export function WorktreeAgentIdleGroupRow({ count, depth, expanded, onToggle }: IdleGroupProps) {
  useMobileColorScheme()
  return (
    <Pressable
      style={({ pressed }) => [
        styles.idleRow,
        { paddingLeft: depth * AGENT_ROW_INDENT_PER_DEPTH },
        pressed && styles.pressed
      ]}
      hitSlop={IDLE_GROUP_HIT_SLOP}
      accessibilityRole="button"
      accessibilityLabel={`${expanded ? 'Hide' : 'Show'} ${count} idle child agents`}
      accessibilityState={{ expanded }}
      onPress={(event) => {
        event.stopPropagation()
        onToggle()
      }}
    >
      <View style={styles.idleDot}>
        <AgentStateDot state="idle" />
      </View>
      <Text style={styles.idleLabel} numberOfLines={1}>
        {`${count} idle`}
      </Text>
      {expanded ? (
        <ChevronDown size={12} color={colors.textMuted} />
      ) : (
        <ChevronRight size={12} color={colors.textMuted} />
      )}
    </Pressable>
  )
}

const styles = themedStyleSheet(() => ({
  toggle: {
    height: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2
  },
  pressed: {
    opacity: 0.72
  },
  count: {
    fontSize: 10,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  idleRow: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: 3
  },
  // Group header is meta, not an agent: dim it so it doesn't read as another row.
  idleDot: {
    opacity: 0.6
  },
  idleLabel: {
    fontSize: 11,
    color: colors.textMuted,
    opacity: 0.8
  }
}))
