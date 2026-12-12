import { memo } from 'react'
import { Text, View } from 'react-native'
import {
  formatNativeChatStamp,
  interpolateNativeChatCopy
} from '../../../src/shared/native-chat-transcript-stamps'
import { NATIVE_CHAT_MESSAGE_FULL_TIME_FORMAT } from '../../../src/shared/native-chat-message-time'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { scaledType } from './mobile-native-chat-message-styles'

let fullTime: Intl.DateTimeFormat | null = null

/** Desktop's `ChatTimeStamp`: the centered time above a turn after a pause or at a new day. */
export const MobileChatTimeStamp = memo(function MobileChatTimeStamp({
  at,
  showDate,
  fontScale
}: {
  at: number
  showDate: boolean
  fontScale: number
}): React.JSX.Element {
  useMobileColorScheme()
  fullTime ??= new Intl.DateTimeFormat(undefined, NATIVE_CHAT_MESSAGE_FULL_TIME_FORMAT)
  return (
    <View style={styles.row}>
      <Text
        style={[styles.text, scaledType(typography.metaSize, fontScale, 5)]}
        accessibilityLabel={fullTime.format(at)}
      >
        {formatNativeChatStamp({ at, showDate }, { translate: interpolateNativeChatCopy })}
      </Text>
    </View>
  )
})

const styles = themedStyleSheet(() => ({
  row: {
    alignItems: 'center',
    paddingTop: spacing.md,
    paddingBottom: spacing.xs
  },
  text: {
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  }
}))
