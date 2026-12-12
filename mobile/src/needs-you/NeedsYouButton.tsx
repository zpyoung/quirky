import { Pressable, Text } from 'react-native'
import { needsYouStyles as styles } from './needs-you-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/** A phone-sized button for the list's answers and actions. */
export function NeedsYouButton({
  label,
  onPress,
  disabled = false,
  tone = 'default',
  testID
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  tone?: 'default' | 'primary' | 'destructive'
  testID?: string
}) {
  useMobileColorScheme()
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        tone === 'primary' && styles.buttonPrimary,
        tone === 'destructive' && styles.buttonDestructive,
        pressed && styles.buttonPressed,
        disabled && styles.buttonDisabled
      ]}
      onPress={onPress}
    >
      <Text style={tone === 'destructive' ? styles.buttonLabelDestructive : styles.buttonLabel}>
        {label}
      </Text>
    </Pressable>
  )
}
