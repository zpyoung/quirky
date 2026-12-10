import { Pressable, Text, View } from 'react-native'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileChatFork } from './use-mobile-chat-fork'

export function MobileChatForkActions({
  fork,
  onSide
}: {
  fork: MobileChatFork
  onSide: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const disabled = fork.unavailable !== null || fork.latest === undefined || fork.pending
  return (
    <View style={styles.row}>
      <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void fork.run({})}>
        <Text style={disabled ? styles.disabled : styles.action}>
          {t('session.chat.fork.latest', 'Fork latest reply')}
        </Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={disabled} onPress={onSide}>
        <Text style={disabled ? styles.disabled : styles.action}>
          {t('session.chat.fork.side', 'Side chat')}
        </Text>
      </Pressable>
      {fork.pending || fork.unavailable ? (
        <Text accessibilityLiveRegion="polite" style={styles.disabled}>
          {fork.pending ? t('session.chat.fork.opening', 'Forking this chat…') : fork.unavailable}
        </Text>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md
  },
  action: { color: colors.textPrimary, fontSize: typography.bodySize, paddingVertical: spacing.sm },
  disabled: {
    color: colors.textSecondary,
    fontSize: typography.bodySize,
    paddingVertical: spacing.sm
  }
}))
