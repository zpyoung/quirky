import { useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { Pressable, Text } from 'react-native'
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

export function MobileNativeChatSuggestion({
  text,
  setDraft
}: {
  text: string
  setDraft: Dispatch<SetStateAction<string>>
}) {
  useMobileColorScheme()
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const accept = (): void => {
    // A gesture finishing after a tab switch must not fill the old tab's draft.
    if (mounted.current) {
      setDraft((draft) => (draft === '' ? text : draft))
    }
  }
  const pan = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX(12)
    .failOffsetX(-10)
    .failOffsetY([-10, 10])
    .onEnd((event, success) => {
      if (success && event.translationX >= 40) {
        accept()
      }
    })

  return (
    <GestureHandlerRootView>
      <GestureDetector gesture={pan} touchAction="pan-y">
        <Pressable
          testID="native-chat-prompt-suggestion"
          accessibilityRole="button"
          accessibilityHint="Copies into your draft without sending"
          onPress={accept}
          style={styles.offer}
        >
          <Text style={styles.text} numberOfLines={2}>
            {text}
          </Text>
          <Text style={styles.hint}>Swipe right or tap to use</Text>
        </Pressable>
      </GestureDetector>
    </GestureHandlerRootView>
  )
}

const styles = themedStyleSheet(() => ({
  offer: {
    marginHorizontal: spacing.md,
    marginBottom: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 44,
    borderColor: colors.borderSubtle,
    borderWidth: 1,
    borderRadius: radii.row,
    backgroundColor: colors.bgRaised
  },
  text: { color: colors.textPrimary, fontSize: typography.bodySize },
  hint: { color: colors.textSecondary, fontSize: typography.metaSize }
}))
