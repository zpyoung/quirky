import Svg, { Path } from 'react-native-svg'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

type Props = {
  size?: number
  color?: string
}

export function QuirkyLogo({ size = 24, color = colors.textPrimary }: Props) {
  useMobileColorScheme()
  return (
    <Svg width={size} height={size} viewBox="5 5 54 54">
      <Path
        fill={color}
        d="M47.702 39.375A22.75 22.75 0 1 0 16.625 47.702A4.75 4.75 0 0 0 21.375 39.475A13.25 13.25 0 1 1 39.475 34.625A4.75 4.75 0 0 0 47.702 39.375Z"
      />
      <Path fill={color} d="M28 39L58 57L30 52Z" />
    </Svg>
  )
}
