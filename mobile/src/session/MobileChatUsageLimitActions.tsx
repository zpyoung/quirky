import { Pressable, Text, View } from 'react-native'
import { useOpenMobileAccounts } from '../accounts/use-open-mobile-accounts'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { MobileUsageLimitContinuation } from './use-mobile-usage-limit-continuation'

export function MobileChatUsageLimitActions({
  action,
  accountsHostId,
  locked
}: {
  action: MobileUsageLimitContinuation
  accountsHostId: string | null
  locked: boolean
}) {
  const t = useMobileTranslation()
  const openAccounts = useOpenMobileAccounts()
  const disabled = locked || action.busy
  return (
    <View style={styles.row}>
      <Text style={styles.hint}>
        {t(
          'session.chat.usageLimit.selection',
          'Switch to a saved account on this chat’s host, then continue when you’re ready.'
        )}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !accountsHostId || locked }}
        disabled={!accountsHostId || locked}
        onPress={() => {
          if (accountsHostId) {
            openAccounts(accountsHostId)
          }
        }}
      >
        <Text style={!accountsHostId || locked ? styles.disabled : styles.action}>
          {t('session.chat.usageLimit.switchAccount', 'Switch Account')}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => void action.continue()}
      >
        <Text style={disabled ? styles.disabled : styles.action}>
          {t('session.chat.usageLimit.continue', 'Continue')}
        </Text>
      </Pressable>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm
  },
  hint: { flexBasis: '100%', color: colors.textSecondary, fontSize: typography.bodySize },
  action: { color: colors.textPrimary, fontSize: typography.bodySize, paddingVertical: spacing.sm },
  disabled: {
    color: colors.textSecondary,
    fontSize: typography.bodySize,
    paddingVertical: spacing.sm
  }
}))
