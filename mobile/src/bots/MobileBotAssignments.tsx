import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import {
  mobileBotAssignmentAction,
  mobileBotAssignments,
  type MobileBotAssignment
} from './mobile-bot-operations'

const REFRESH_MS = 15_000

const BLOCKER_TEXT: Readonly<Record<string, string>> = {
  'awaiting-result': 'waiting for a result',
  'awaiting-review': 'needs an independent review',
  'review-failed': 'review failed',
  'awaiting-checks': 'checks not passed yet',
  'checks-failed': 'checks failed',
  'awaiting-monitor': 'Shepherd has not confirmed the PR',
  'evidence-stale': 'evidence is for an older commit',
  'children-open': 'children still open',
  'deadline-passed': 'past its deadline',
  'worker-disconnected': 'worker disconnected; retry to relaunch',
  'worker-unverifiable': 'can’t confirm the worker is still running',
  'worker-stop-needed': 'Quirky couldn’t stop a worker; stop it yourself',
  'delegation-unconfirmed': 'Quirky couldn’t confirm its research stopped; it may still have run',
  'wake-waiting': 'wake waiting to be delivered'
}

function stateText(assignment: MobileBotAssignment): string {
  if (assignment.state === 'done') {
    return assignment.parentAssignmentId === null ? 'Ready for you' : 'Done'
  }
  if (assignment.state === 'canceled') {
    return [
      `Canceled${assignment.cancelReason ? `: ${assignment.cancelReason}` : ''}`,
      ...assignment.blockers.map((blocker) => BLOCKER_TEXT[blocker] ?? blocker)
    ].join(' · ')
  }
  return assignment.blockers.length === 0
    ? 'Open'
    : assignment.blockers.map((blocker) => BLOCKER_TEXT[blocker] ?? blocker).join(' · ')
}

/** Parents before their children, each tree in the order it was opened. */
function treeOrder(assignments: readonly MobileBotAssignment[]): MobileBotAssignment[] {
  const known = new Set(assignments.map(({ assignmentId }) => assignmentId))
  const ordered: MobileBotAssignment[] = []
  const visit = (assignment: MobileBotAssignment): void => {
    ordered.push(assignment)
    assignments
      .filter(({ parentAssignmentId }) => parentAssignmentId === assignment.assignmentId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .forEach(visit)
  }
  assignments
    .filter(
      ({ parentAssignmentId }) => parentAssignmentId === null || !known.has(parentAssignmentId)
    )
    .sort((a, b) => b.createdAt - a.createdAt)
    .forEach(visit)
  return ordered
}

/**
 * A bot's assignment trees with their blockers, attempt and usage, and your Retry and Cancel, as
 * the computer shows them. Hidden on hosts too old to keep assignments.
 */
export function MobileBotAssignments({
  client,
  connected,
  botId
}: {
  client: RpcClient | null
  connected: boolean
  botId: string
}) {
  const [assignments, setAssignments] = useState<MobileBotAssignment[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const read = useCallback(async () => {
    if (client === null) {
      return
    }
    try {
      const result = mobileBotAssignments.interpret(
        await mobileBotAssignments.request(client, { botId })
      )
      setAssignments(result.assignments)
    } catch {
      setAssignments(null)
    }
  }, [client, botId])
  useEffect(() => {
    if (!connected) {
      return
    }
    void read()
    const timer = setInterval(() => void read(), REFRESH_MS)
    return () => clearInterval(timer)
  }, [connected, read])
  if (assignments === null || assignments.length === 0) {
    return null
  }
  const act = async (assignment: MobileBotAssignment, action: 'cancel' | 'retry') => {
    if (client === null || busy) {
      return
    }
    setBusy(assignment.assignmentId)
    setError(null)
    try {
      mobileBotAssignmentAction.interpret(
        await mobileBotAssignmentAction.request(client, {
          assignmentId: assignment.assignmentId,
          action
        })
      )
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not change this assignment.')
    } finally {
      setBusy(null)
      void read()
    }
  }
  return (
    <View style={styles.panel} testID="mobile-bot-assignments">
      <Text style={styles.heading}>Assignments</Text>
      {treeOrder(assignments).map((assignment) => (
        <View
          key={assignment.assignmentId}
          style={[styles.row, { paddingLeft: Math.min(assignment.depth, 3) * spacing.md }]}
          testID="mobile-bot-assignment"
        >
          <Text style={styles.text}>{assignment.title}</Text>
          <Text style={styles.secondary}>
            {`${assignment.kind}${assignment.attempt > 1 ? ` · attempt ${assignment.attempt}` : ''} · ${stateText(assignment)}`}
          </Text>
          <Text style={styles.secondary}>
            {`${assignment.usage.turns} turns, ${assignment.usage.rewakes} rewakes${assignment.budgetRef ? ` · budget ${assignment.budgetRef}` : ''}`}
          </Text>
          {assignment.state === 'open' ? (
            <View style={styles.actions}>
              {assignment.parentAssignmentId === null ? null : (
                <NeedsYouButton
                  label="Retry"
                  disabled={!connected || busy !== null}
                  onPress={() => void act(assignment, 'retry')}
                />
              )}
              <NeedsYouButton
                label="Cancel"
                disabled={!connected || busy !== null}
                onPress={() => void act(assignment, 'cancel')}
              />
            </View>
          ) : null}
        </View>
      ))}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  panel: { gap: spacing.sm, padding: spacing.md, backgroundColor: colors.bgPanel },
  heading: { fontSize: typography.metaSize, color: colors.textSecondary },
  row: { gap: spacing.xs },
  actions: { flexDirection: 'row', gap: spacing.sm },
  text: { fontSize: typography.bodySize, color: colors.textPrimary },
  secondary: { fontSize: typography.metaSize, color: colors.textSecondary },
  error: { fontSize: typography.metaSize, color: colors.statusRed }
}))
