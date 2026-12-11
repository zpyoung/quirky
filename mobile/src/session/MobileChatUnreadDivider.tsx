import { memo } from 'react'
import { Text, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { scaledType } from './mobile-native-chat-message-styles'

// one wave every 5 units, stretched to the width it is given
const WAVE = `M0 3 Q2.5 0 5 3 ${Array.from({ length: 39 }, (_, at) => `T${(at + 2) * 5} 3`).join(' ')}`

function Wave(): React.JSX.Element {
  return (
    <View style={styles.wave} importantForAccessibility="no-hide-descendants" aria-hidden>
      <Svg width="100%" height={6} viewBox="0 0 200 6" preserveAspectRatio="none">
        <Path
          d={WAVE}
          fill="none"
          stroke={colors.chatUnread}
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
      </Svg>
    </View>
  )
}

/** Desktop's `ChatUnreadDivider`: the wavy "New" line above the first reply the owner has not
 *  seen, as the owning host recorded it when the chat opened. */
export const MobileChatUnreadDivider = memo(function MobileChatUnreadDivider({
  fontScale
}: {
  fontScale: number
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <View style={styles.row} accessible accessibilityRole="text" accessibilityLabel="New">
      <Wave />
      <Text style={[styles.label, scaledType(typography.metaSize, fontScale, 5)]}>New</Text>
      <Wave />
    </View>
  )
})

const styles = themedStyleSheet(() => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs
  },
  wave: {
    flex: 1,
    height: 6
  },
  label: {
    color: colors.chatUnread
  }
}))
