import { useContext, useState } from 'react'
import { Pressable, StyleSheet, Text } from 'react-native'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { MobileConsultOutcome } from './mobile-native-chat-consult-actions'
import { MobileNativeChatConsultContext } from './mobile-native-chat-consult-context'

/** A small action on a consult row: a pill button, as the chat's other inline actions are. */
export function ConsultRowButton({
  label,
  onPress,
  disabled = false,
  primary = false
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  primary?: boolean
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={6}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary && styles.buttonPrimary,
        pressed && !disabled && styles.buttonPressed,
        disabled && styles.buttonDisabled
      ]}
    >
      <Text style={[styles.buttonText, primary && styles.buttonTextPrimary]}>{label}</Text>
    </Pressable>
  )
}

/** Runs a consult call while `busy` holds its buttons, and shows why it didn't go through. */
export function useConsultCall(): {
  busy: boolean
  run: (call: () => Promise<MobileConsultOutcome>, onAccepted?: () => void) => void
} {
  const consult = useContext(MobileNativeChatConsultContext)
  const [busy, setBusy] = useState(false)
  return {
    busy,
    run: (call, onAccepted) => {
      setBusy(true)
      void call().then((outcome) => {
        setBusy(false)
        if (outcome.status === 'accepted') {
          onAccepted?.()
        } else {
          consult?.reportError(outcome.message)
        }
      })
    }
  }
}

const styles = themedStyleSheet(() => ({
  button: {
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.button,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder,
    backgroundColor: colors.bgRaised
  },
  buttonPrimary: { backgroundColor: colors.accent, borderColor: colors.accent },
  buttonPressed: { opacity: 0.7 },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: colors.textPrimary, fontSize: typography.metaSize + 1, fontWeight: '600' },
  buttonTextPrimary: { color: colors.onAccent }
}))
