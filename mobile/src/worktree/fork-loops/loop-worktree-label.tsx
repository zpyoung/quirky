import { Text } from 'react-native'
import type { LoopWorktreeSummary, PauseReason } from '../../../../src/shared/fork-loops/loop-types'
import { colors } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'

const PAUSE_REASON_TEXT: Record<PauseReason, string> = {
  user: 'paused by you',
  'cap-iterations': 'iteration cap reached',
  'cap-time': 'time cap reached',
  'cap-cost': 'cost cap reached',
  'no-progress': 'no progress',
  'protected-path': 'touched a protected path',
  'agent-blocked': 'agent blocked',
  'agent-decide': 'agent needs a decision',
  crashed: 'agent kept crashing',
  'usage-limit': 'usage limit reached',
  'interrupted-by-restart': 'interrupted by restart',
  unverifiable: 'lost contact with host',
  'ask-before-next': 'waiting for your OK',
  'queue-exhausted': 'queue is empty',
  'measurement-unavailable': 'goal could not be measured',
  'checkpoint-recovery': 'earlier result was better'
}

const PAUSE_REASON_LOOKUP = new Map<string, string>(Object.entries(PAUSE_REASON_TEXT))

// hosts newer than this client may send reasons it has no text for
function describePauseReason(reason: string): string {
  return PAUSE_REASON_LOOKUP.get(reason) ?? reason.replaceAll('-', ' ')
}

// a status left out here, or one this client doesn't know, keeps the ordinary label
const GOAL_STATUS_TEXT = new Map<string, string>([
  ['working', 'working'],
  ['checking', 'checking the result'],
  ['waiting', 'waiting'],
  ['healthy', 'healthy'],
  ['decision', 'decision needed on your computer'],
  ['best-effort', 'best effort'],
  ['result-unknown', 'result unknown'],
  ['verified', 'verified complete']
])

const RUNNING_RACES: ReadonlySet<string> = new Set([
  'requested',
  'calibrating',
  'running',
  'checking',
  'selected',
  'applying'
])
const WAITING_RACES: ReadonlySet<string> = new Set(['needs-choice', 'conflict', 'interrupted'])

/** Null without a race, and for a race state that only a newer host knows. */
function describeRace({ race }: LoopWorktreeSummary['primary']): string | null {
  if (race && WAITING_RACES.has(race.state)) {
    return 'needs your choice on your computer'
  }
  return race && RUNNING_RACES.has(race.state) ? `racing ${race.workers.total} approaches` : null
}

function describeLoopState(loop: LoopWorktreeSummary['primary']): string {
  const { state, pauseReason, goalStatus } = loop
  const race = goalStatus === 'decision' ? null : describeRace(loop)
  if (race) {
    return race
  }
  const goal = goalStatus && GOAL_STATUS_TEXT.get(goalStatus)
  if (goal) {
    return goal
  }
  if (state === 'needs-you') {
    return 'needs you'
  }
  if (state === 'paused' && pauseReason) {
    return `paused: ${describePauseReason(pauseReason)}`
  }
  return state
}

/** The one-line loop status shown on a worktree row, e.g. `Loop 3/10 · running`. */
export function formatLoopWorktreeLabel(loop: LoopWorktreeSummary): string {
  const { asksForResult, iterationsCompleted, maxIterations } = loop.primary
  const progress =
    maxIterations === undefined
      ? `${iterationsCompleted}`
      : `${iterationsCompleted}/${maxIterations}`
  const question = asksForResult ? ' · choose a result on your computer' : ''
  return `Loop ${progress} · ${describeLoopState(loop.primary)}${question}`
}

/** Renders nothing when the host sent no loop, so older hosts show the row unchanged. */
export function LoopWorktreeLabel({ loop }: { loop: LoopWorktreeSummary | undefined }) {
  useMobileColorScheme()
  if (!loop) {
    return null
  }
  return (
    <Text style={styles.label} numberOfLines={1}>
      {formatLoopWorktreeLabel(loop)}
    </Text>
  )
}

const styles = themedStyleSheet(() => ({
  label: {
    fontSize: 10,
    color: colors.textMuted,
    marginTop: 2
  }
}))
