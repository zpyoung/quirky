import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ListChecks } from 'lucide-react-native'
import type { AgentJournalBrainstormStateItem } from '../../../../src/shared/agent-session-brainstorm/brainstorm-journal-items'
import { colors, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { BrainstormButton } from './MobileBrainstormControls'
import { MobileBrainstormDecisionsDrawer } from './MobileBrainstormDecisionsDrawer'
import type { MobileBrainstormActions } from './mobile-brainstorm-operations'
import { useMobileBrainstormSubmission } from './use-mobile-brainstorm-submission'

const PAUSE_REASONS: Record<
  NonNullable<AgentJournalBrainstormStateItem['paused']>['reason'],
  string
> = {
  'usage-limit': 'the agent hit a usage limit',
  exited: 'the agent stopped',
  'start-failed': 'the agent did not start'
}

type Props = {
  state: AgentJournalBrainstormStateItem
  actions: MobileBrainstormActions | null
}

/**
 * The brainstorm's strip at the top of the chat: its title, the read-only mark, the decisions
 * button with its count, and the one banner the brainstorm needs the owner to act on.
 */
export function MobileBrainstormHeader({ state, actions }: Props): React.JSX.Element {
  useMobileColorScheme()
  const [decisionsOpen, setDecisionsOpen] = useState(false)
  const { busy, error, run } = useMobileBrainstormSubmission()
  const disabled = busy || actions === null
  const count = state.decisions.length
  const act = (
    send: (each: MobileBrainstormActions) => ReturnType<MobileBrainstormActions['remind']>
  ) => {
    if (actions) {
      void run(() => send(actions))
    }
  }
  return (
    <View style={styles.root}>
      <View style={styles.row}>
        <View style={styles.titleBlock}>
          <Text style={styles.title} numberOfLines={1}>
            {state.title}
          </Text>
          {state.readOnly ? <Text style={styles.chip}>Read-only until hand-off</Text> : null}
        </View>
        <Pressable
          style={styles.decisions}
          onPress={() => setDecisionsOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`Decisions, ${count}`}
          hitSlop={8}
        >
          <ListChecks size={15} color={colors.textPrimary} strokeWidth={2.2} />
          <Text style={styles.decisionsText}>{`Decisions ${count}`}</Text>
        </Pressable>
      </View>
      {state.status && !state.paused ? (
        <View style={styles.row}>
          <Text style={styles.status} numberOfLines={2}>
            {state.status.progress
              ? `${state.status.text}  ·  ${state.status.progress}`
              : state.status.text}
          </Text>
          {state.status.interruptible ? (
            <BrainstormButton
              label="Continue without the rest"
              onPress={() => act((each) => each.continueWithoutRest())}
              disabled={disabled}
            />
          ) : null}
        </View>
      ) : null}
      {state.paused ? (
        <View style={styles.row}>
          <Text style={styles.banner}>{`Paused: ${PAUSE_REASONS[state.paused.reason]}.`}</Text>
          <BrainstormButton
            label="Resume"
            onPress={() => act((each) => each.resume())}
            disabled={disabled}
            primary
          />
        </View>
      ) : null}
      {state.stalled && !state.paused ? (
        <View style={styles.row}>
          <Text style={styles.banner}>The agent didn't post a step.</Text>
          <BrainstormButton
            label="Remind again"
            onPress={() => act((each) => each.remind())}
            disabled={disabled}
          />
        </View>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <MobileBrainstormDecisionsDrawer
        visible={decisionsOpen}
        decisions={state.decisions}
        actions={actions}
        onClose={() => setDecisionsOpen(false)}
      />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  root: {
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.bgPanel,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  titleBlock: { flex: 1, gap: 2 },
  title: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '700' },
  chip: { color: colors.statusAmber, fontSize: typography.metaSize, fontWeight: '600' },
  decisions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.button,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  decisionsText: { color: colors.textPrimary, fontSize: typography.metaSize, fontWeight: '600' },
  status: { flex: 1, color: colors.textSecondary, fontSize: typography.metaSize },
  banner: { flex: 1, color: colors.statusAmber, fontSize: typography.metaSize },
  error: { color: colors.statusRed, fontSize: typography.metaSize }
}))
