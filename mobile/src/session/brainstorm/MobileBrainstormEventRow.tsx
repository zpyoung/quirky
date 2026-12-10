import { Text } from 'react-native'
import { colors, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'

/** An owner action sent to the brainstorm agent, shown as the line it stands for. */
export function MobileBrainstormEventRow({ label }: { label: string }): React.JSX.Element {
  useMobileColorScheme()
  return <Text style={styles.label}>{label}</Text>
}

const styles = themedStyleSheet(() => ({
  label: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs
  }
}))
