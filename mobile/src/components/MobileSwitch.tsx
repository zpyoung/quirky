import { Switch } from 'react-native'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

export type MobileSwitchProps = {
  value: boolean
  onValueChange: (value: boolean) => void
  accessibilityLabel: string
  disabled?: boolean
  testID?: string
}

/** The app's switch: neutral track and thumb, no platform accent. */
export function MobileSwitch(props: MobileSwitchProps) {
  useMobileColorScheme()
  // react-native-web paints an "on" thumb with its own teal unless given activeThumbColor, a prop
  // React Native's types do not declare.
  const onThumb = { activeThumbColor: colors.textPrimary }
  return (
    <Switch
      {...props}
      {...onThumb}
      trackColor={{ false: colors.bgRaised, true: colors.textSecondary }}
      thumbColor={colors.textPrimary}
    />
  )
}
