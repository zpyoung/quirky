import { useContext } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileNativeChatConsultContext } from './mobile-native-chat-consult-context'
import type { ConsultItemOf } from './mobile-native-chat-consult-items'
import { ConsultRowButton, useConsultCall } from './MobileNativeChatConsultRowButton'

/**
 * The running debate's controls above the composer, where they stay in reach however far the
 * transcript scrolls: Wrap up (finish this turn, then summary and peer check), Stop (cancel the
 * active turn, no summary) and +1 round.
 */
export function MobileNativeChatDebateControls({
  round
}: {
  /** The debate's newest round, while it still runs. */
  round: ConsultItemOf<'debate-round'>
}): React.JSX.Element | null {
  useMobileColorScheme()
  const consult = useContext(MobileNativeChatConsultContext)
  const { busy, run } = useConsultCall()
  if (!consult) {
    return null
  }
  const { debateId, peerName, round: current, rounds, state } = round.body
  const act = (action: 'wrap-up' | 'stop' | 'add-round') =>
    run(() => consult.actions.debateControl(debateId, action))
  return (
    <View testID="native-chat-debate-controls" style={styles.strip}>
      <Text style={styles.title} numberOfLines={1}>
        {`Debate with ${peerName} · ${current} of ${rounds}`}
      </Text>
      {state === 'running' ? (
        <ConsultRowButton label="Wrap up" disabled={busy} onPress={() => act('wrap-up')} />
      ) : null}
      <ConsultRowButton label="+1 round" disabled={busy} onPress={() => act('add-round')} />
      <ConsultRowButton label="Stop" disabled={busy} onPress={() => act('stop')} />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.sm,
    paddingVertical: spacing.xs,
    backgroundColor: colors.bgPanel,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle
  },
  title: { flex: 1, color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' }
}))
