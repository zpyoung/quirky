import { memo } from 'react'
import { Text } from 'react-native'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { scaledType } from './mobile-native-chat-message-styles'

/** Desktop's `ChatReplyQuote`: the message a sent reply quoted, above the owner's bubble, from the
 *  excerpt saved in the reply's own text, so it reads even after the quoted message paged out. */
export const MobileChatReplyQuote = memo(function MobileChatReplyQuote({
  excerpt,
  fontScale
}: {
  excerpt: string
  fontScale: number
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <Text
      style={[styles.quote, scaledType(typography.metaSize, fontScale, 5)]}
      numberOfLines={3}
      accessibilityLabel={`Replied to: ${excerpt}`}
    >
      {excerpt}
    </Text>
  )
})

const styles = themedStyleSheet(() => ({
  quote: {
    maxWidth: '66%',
    marginBottom: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.card,
    backgroundColor: colors.chatAgentSurface,
    color: colors.textMuted,
    overflow: 'hidden'
  }
}))
