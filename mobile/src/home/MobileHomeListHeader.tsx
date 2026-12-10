import { Text, View } from 'react-native'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileHomeAppUpdateCard } from './MobileHomeAppUpdateCard'

export function MobileHomeListHeader() {
  useMobileColorScheme()
  return (
    <View>
      <MobileHomeAppUpdateCard />
      <Text style={styles.sectionHeading}>Computers</Text>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  sectionHeading: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.xs
  }
}))
