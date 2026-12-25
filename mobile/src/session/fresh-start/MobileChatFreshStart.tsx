import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { MobileFreshStartSheet } from './MobileFreshStartSheet'
import { mobileStartFreshWords } from './mobile-fresh-start-words'
import { useMobileFreshStart, type MobileFreshStartArgs } from './use-mobile-fresh-start'

/** Goes on with a stalled request in a new chat, from the paired phone. */
export function MobileChatFreshStart(props: MobileFreshStartArgs): React.JSX.Element {
  const t = useMobileTranslation()
  const { step, flow } = useMobileFreshStart(props)
  const isBusy = step.at === 'checking' || step.at === 'starting'
  const disabled = !props.connected || isBusy
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled, busy: isBusy }}
        disabled={disabled}
        onPress={flow.open}
      >
        <Text style={disabled ? styles.disabled : styles.action}>{mobileStartFreshWords(t)}</Text>
      </Pressable>
      <MobileFreshStartSheet step={step} flow={flow} />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  row: { flexDirection: 'row', paddingHorizontal: spacing.md },
  action: { color: colors.textPrimary, fontSize: typography.bodySize, paddingVertical: spacing.sm },
  disabled: {
    color: colors.textSecondary,
    fontSize: typography.bodySize,
    paddingVertical: spacing.sm
  }
}))
