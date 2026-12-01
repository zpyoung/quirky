import { StyleSheet, Text } from 'react-native'
import { colors, spacing, typography } from '../../theme/mobile-theme'

/** An owner action sent to the brainstorm agent, shown as the line it stands for. */
export function MobileBrainstormEventRow({ label }: { label: string }): React.JSX.Element {
  return <Text style={styles.label}>{label}</Text>
}

const styles = StyleSheet.create({
  label: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs
  }
})
