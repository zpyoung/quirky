import { Activity } from 'lucide-react-native'
import { Animated, View } from 'react-native'
import type { AgentDotState } from '../worktree/agent-row-display'
import { colors, paletteForScheme } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useWorkingRingRotation } from './use-working-ring-rotation'
import { useReducedMotionEnabled } from '../platform/use-reduced-motion'

// Per-agent state indicator, 1:1 with desktop AgentStateDot
// (src/renderer/src/components/AgentStateDot.tsx): blue spinner for 'working',
// green for 'done', amber for blocked/waiting (needs you), red for failed, muted for a user's Stop
// ('interrupted'), amber for 'unconfirmed' (desktop's missing-evidence tone), neutral for idle. Distinct from the
// worktree-level AgentSpinner, which collapses the agent vocabulary into the 5-state
// rollup the sidebar dot uses.
const dotColors = (): Record<
  Exclude<AgentDotState, 'working' | 'monitoring' | 'unverifiable'>,
  string
> => ({
  done: colors.statusGreen,
  blocked: colors.statusAmber,
  waiting: colors.statusAmber,
  interrupted: colors.textMuted,
  failed: colors.statusRed,
  unconfirmed: colors.statusAmber,
  idle: 'rgba(115,115,115,0.4)'
})
export const AGENT_WORKING_COLOR = paletteForScheme('dark').statusBlue

/** `unverifiable` is a row's lost contact: desktop's dashed amber ring, a missing-evidence
 *  mark rather than a state claim. */
export function AgentStateDot({ state }: { state: AgentDotState }) {
  useMobileColorScheme()
  if (state === 'working') {
    return <WorkingDot />
  }

  if (state === 'monitoring') {
    return (
      <View style={styles.wrapper} accessibilityLabel="Monitoring background tasks">
        <Activity size={10} color={colors.statusBlue} />
      </View>
    )
  }

  if (state === 'unverifiable') {
    return (
      <View style={styles.wrapper} accessibilityLabel="No recent update">
        <View style={styles.dashedRing} />
      </View>
    )
  }

  return (
    <View style={styles.wrapper}>
      <View style={[styles.dot, { backgroundColor: dotColors()[state] }]} />
    </View>
  )
}

function WorkingDot() {
  const reducedMotion = useReducedMotionEnabled()
  const rotate = useWorkingRingRotation(reducedMotion === false)
  return (
    <View style={styles.wrapper}>
      <Animated.View style={[styles.spinner, { transform: [{ rotate }] }]} />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  wrapper: { width: 10, height: 10, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 6, height: 6, borderRadius: 3 },
  dashedRing: {
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.statusAmber
  },
  spinner: {
    width: 6,
    height: 6,
    borderRadius: 3,
    borderWidth: 1.5,
    borderColor: colors.statusBlue,
    borderTopColor: 'transparent'
  }
}))
