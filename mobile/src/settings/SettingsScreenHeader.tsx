import { Pressable, Text, View } from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

const topRowStyles = { inset: 'topRow', flush: 'topRowFlush', tight: 'topRowTight' } as const

/** Back button and title of a settings screen; `spacing` picks the gap around the row. */
export function SettingsScreenHeader({
  title,
  onBack,
  backLabel = 'Back',
  hitSlop,
  spacing: gap = 'inset'
}: {
  title: string
  onBack: () => void
  backLabel?: string
  hitSlop?: number
  spacing?: keyof typeof topRowStyles
}) {
  useMobileColorScheme()
  return (
    <View style={styles[topRowStyles[gap]]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={backLabel}
        style={styles.backButton}
        hitSlop={hitSlop}
        onPress={onBack}
      >
        <ChevronLeft size={22} color={colors.textSecondary} />
      </Pressable>
      <Text style={styles.heading}>{title}</Text>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.sm,
    marginBottom: spacing.lg
  },
  topRowFlush: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.xl
  },
  topRowTight: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.lg
  },
  backButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.sm
  },
  heading: {
    fontSize: 20,
    fontWeight: '700',
    color: colors.textPrimary
  }
}))
