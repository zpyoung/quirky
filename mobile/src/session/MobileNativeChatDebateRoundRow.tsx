import type { DebateDestination } from '../../../src/shared/rpc-contract/consult-params'
import { destinationTitle } from '../../../src/shared/consult/consult-debate-decision-draft'
import { useContext, useEffect, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileNativeChatConsultContext } from './mobile-native-chat-consult-context'
import type { ConsultItemOf } from './mobile-native-chat-consult-items'
import { scaledType } from './mobile-native-chat-message-styles'
import { ConsultRowButton } from './MobileNativeChatConsultRowButton'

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
 * finished debate's newest round, export actions. Its running controls sit above the composer,
 * not on the marker.
 */
export function MobileNativeChatDebateRoundRow({
  item,
  latest = false,
  fontScale = 1
}: {
  item: DebateRoundItem
  /** The debate's newest round, which carries export actions once it finished. */
  latest?: boolean
  fontScale?: number
}): React.JSX.Element {
  useMobileColorScheme()
  const consult = useContext(MobileNativeChatConsultContext)
  const { peerName, round, rounds, state, topic, decision } = item.body
  const [entries, setEntries] = useState<DebateDestination[]>([])
  const actions = consult?.actions
  const eligible = latest && state === 'finished' && decision.state !== 'saved'
  useEffect(() => {
    if (!actions || !eligible) {
      return
    }
    let current = true
    void actions.destinations().then((destinations) => {
      if (current) {
        setEntries(destinations)
      }
    })
    return () => {
      current = false
    }
  }, [actions, eligible, item.body.debateId])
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
          {`Saved as ${decision.decisionId}`}
        </Text>
      ) : null}
      {eligible && consult && entries.length > 0 ? (
        <View style={styles.save}>
          {entries.map((entry) => {
            const title = destinationTitle(entry, Intl.DateTimeFormat().resolvedOptions().locale)
            return (
              <ConsultRowButton
                key={entry.pluginKey}
                label={entries.length > 1 ? `${title} · ${entry.pluginKey}` : title}
                onPress={() => consult.openSaveDecision(item, entry)}
              />
            )
          })}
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
