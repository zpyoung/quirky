import { Pressable, Text } from 'react-native'
import { issueStyles as styles } from './mobile-issues-styles'

export function MobileIssueButton({
  label,
  onPress,
  disabled,
  primary
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  primary?: boolean
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary && styles.primaryButton,
        pressed && !primary && styles.pressed,
        disabled && styles.quietButton
      ]}
    >
      <Text style={primary ? styles.primaryButtonText : styles.buttonText}>{label}</Text>
    </Pressable>
  )
}
