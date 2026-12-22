import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { colors } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { settingsScreenStyles } from './settings-screen-styles'

/** A settings row that opens a picker: the label, its current value and a chevron. */
export function SettingsNavRow({
  icon,
  label,
  value,
  onPress,
  disabled,
  accessibilityRole,
  accessibilityLabel
}: {
  icon?: ReactNode
  label: string
  value: ReactNode
  onPress: () => void
  disabled?: boolean
  accessibilityRole?: 'button'
  accessibilityLabel?: string
}) {
  useMobileColorScheme()
  return (
    <Pressable
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
      onPress={onPress}
      disabled={disabled}
    >
      {icon}
      <View style={styles.rowContent}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={styles.rowSublabel}>{value}</Text>
      </View>
      <ChevronRight size={16} color={colors.textMuted} />
    </Pressable>
  )
}

const styles = themedStyleSheet(settingsScreenStyles)
