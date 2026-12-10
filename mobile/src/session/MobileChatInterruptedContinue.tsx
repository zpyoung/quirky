import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { MobileInterruptedContinue } from './use-mobile-interrupted-continue'

export function MobileChatInterruptedContinue({
  action,
  locked
}: {
  action: MobileInterruptedContinue
  locked: boolean
}) {
  const t = useMobileTranslation()
  const disabled = locked || action.unavailable !== null
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => void action.run()}
      >
        <Text style={disabled ? styles.hint : styles.action}>
          {t('session.chat.continueInterrupted', 'Continue stopped reply')}
        </Text>
      </Pressable>
      {action.unavailable ? <Text style={styles.hint}>{action.unavailable}</Text> : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  row: { gap: spacing.xs, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  hint: { color: colors.textSecondary, fontSize: typography.bodySize },
  action: { color: colors.textPrimary, fontSize: typography.bodySize }
}))
