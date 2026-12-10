import { useContext } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileNativeChatConsultContext } from './mobile-native-chat-consult-context'
import type { ConsultItemOf } from './mobile-native-chat-consult-items'
import { scaledType } from './mobile-native-chat-message-styles'
import { ConsultRowButton } from './MobileNativeChatConsultRowButton'

const NO_PROJECT = 'This workspace has no Quirky project to file a decision in.'

type DebateRoundItem = ConsultItemOf<'debate-round'>

function stateWords(state: DebateRoundItem['body']['state']): string | null {
  switch (state) {
    case 'running':
      return null
    case 'wrapping-up':
      return 'wrapping up'
    case 'paused':
      return 'paused'
    case 'finished':
      return 'finished'
    case 'stopped':
      return 'stopped'
  }
}

/**
 * The marker a debate round starts under: who debates whom and which round of how many, and on a
 * finished debate's newest round, Save as decision. Its running controls sit above the composer,
 * not on the marker.
 */
export function MobileNativeChatDebateRoundRow({
  item,
  latest = false,
  fontScale = 1
}: {
  item: DebateRoundItem
  /** The debate's newest round, which carries Save as decision once it finished. */
  latest?: boolean
  fontScale?: number
}): React.JSX.Element {
  useMobileColorScheme()
  const consult = useContext(MobileNativeChatConsultContext)
  const { peerName, round, rounds, state, topic, decision } = item.body
  const suffix = stateWords(state)
  const label = `Debate: ${consult?.leadLabel ?? 'the lead'} vs ${peerName} · Round ${round} of ${rounds}${suffix === null ? '' : ` · ${suffix}`}`
  return (
    <View style={styles.column} accessibilityRole="text" accessibilityLabel={`${label}. ${topic}`}>
      <View style={styles.divider}>
        <View style={styles.rule} />
        <Text style={[styles.label, scaledType(typography.metaSize, fontScale)]} numberOfLines={2}>
          {label}
        </Text>
        <View style={styles.rule} />
      </View>
      {state === 'finished' && decision.state === 'saved' && decision.decisionId !== null ? (
        <Text style={[styles.note, scaledType(typography.metaSize, fontScale)]}>
          {`Saved as decision ${decision.decisionId}`}
        </Text>
      ) : null}
      {latest && consult && state === 'finished' && decision.state !== 'saved' ? (
        <View style={styles.save}>
          <ConsultRowButton
            label="Save as decision"
            disabled={decision.state === 'unavailable'}
            onPress={() => consult.openSaveDecision(item)}
          />
          {decision.state === 'unavailable' ? (
            <Text style={[styles.note, scaledType(typography.metaSize, fontScale)]}>
              {decision.reason ?? NO_PROJECT}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  column: { gap: spacing.xs },
  divider: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rule: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.borderSubtle },
  label: { flexShrink: 1, color: colors.textMuted, textAlign: 'center' },
  note: { color: colors.textMuted, textAlign: 'center' },
  save: { alignItems: 'center', gap: spacing.xs }
}))
