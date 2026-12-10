import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { NATIVE_CHAT_TURN_STATUS_COPY } from '../../../src/shared/native-chat-turn-status'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/** The earlier turn's folded rail, as one line that says what is inside and opens it. Desktop
 *  parity: `TurnStub`. */
export function MobileNativeChatTurnStub({
  label,
  expanded,
  onToggle
}: {
  /** `nativeChatTurnStubLabel` of the turn's rail. */
  label: string
  expanded: boolean
  onToggle: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  const text = label.length > 0 ? label : NATIVE_CHAT_TURN_STATUS_COPY.toggleDetails
  return (
    <Pressable
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      onPress={onToggle}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={text}
    >
      <View style={expanded ? styles.caretOpen : undefined}>
        <ChevronRight size={14} color={colors.textMuted} strokeWidth={2} />
      </View>
      <Text style={styles.label} numberOfLines={1}>
        {text}
      </Text>
    </Pressable>
  )
}

const styles = themedStyleSheet(() => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 32,
    paddingHorizontal: spacing.lg
  },
  pressed: {
    opacity: 0.6
  },
  label: {
    color: colors.textMuted,
    fontSize: typography.bodySize,
    flexShrink: 1
  },
  caretOpen: {
    transform: [{ rotate: '90deg' }]
  }
}))
