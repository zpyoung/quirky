import { Pressable, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/**
 * A dismissible notice above the list. Warnings mark uncertainty; only failures interrupt a reader.
 */
export function HostRouteNoticeBanner({
  message,
  tone = 'notice',
  onDismiss,
  action
}: {
  message: string
  tone?: 'notice' | 'warning' | 'failure'
  onDismiss?: () => void
  action?: { label: string; onPress: () => void }
}) {
  useMobileColorScheme()
  return (
    <View
      style={[styles.banner, tone !== 'notice' && styles[tone]]}
      accessibilityRole={tone === 'failure' ? 'alert' : undefined}
      accessibilityLiveRegion={tone === 'failure' ? 'assertive' : 'polite'}
    >
      <Text style={styles.text}>{message}</Text>
      {action ? (
        <Pressable onPress={action.onPress} accessibilityRole="button" style={styles.dismiss}>
          <Text style={styles.actionText}>{action.label}</Text>
        </Pressable>
      ) : null}
      {onDismiss ? (
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel="Dismiss notice"
          hitSlop={spacing.sm}
          style={styles.dismiss}
        >
          <X size={16} color={colors.textMuted} />
        </Pressable>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.bgPanel,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  warning: { borderBottomColor: colors.statusAmber },
  failure: { borderBottomColor: colors.statusRed },
  text: { flex: 1, color: colors.textSecondary, fontSize: 13 },
  actionText: { color: colors.accent, fontWeight: '600' },
  dismiss: { padding: spacing.xs }
}))
