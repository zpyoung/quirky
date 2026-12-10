import { useRef, type ReactNode } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSoftKeyboard } from '../platform/keyboard-occlusion'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { NeedsYouSections } from './NeedsYouSections'
import type { NeedsYouSourceTarget } from './needs-you-source-target'
import { useNeedsYou } from './use-needs-you'

/**
 * The Needs you tab: everything waiting on you across the paired hosts, oldest first. `focusItemId`
 * is the item a push named; the list scrolls to it once it is on screen.
 */
export function NeedsYouScreen({
  pairedHostIds,
  focusItemId,
  focusHostId,
  onOpenSource,
  footer
}: {
  pairedHostIds: readonly string[]
  focusItemId: string | null
  focusHostId?: string | null
  onOpenSource: (target: NeedsYouSourceTarget) => void
  footer?: ReactNode
}) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const keyboard = useSoftKeyboard()
  const controller = useNeedsYou(pairedHostIds)
  const scrollRef = useRef<ScrollView>(null)

  return (
    <View style={[styles.container, { paddingTop: insets.top + spacing.sm }]}>
      <View style={styles.topRow}>
        <Text style={styles.heading}>Needs you</Text>
        <Text style={styles.subtitle}>oldest first</Text>
      </View>
      <ScrollView ref={scrollRef} style={styles.list} keyboardShouldPersistTaps="handled">
        <NeedsYouSections
          controller={controller}
          variant="tab"
          focusItemId={focusItemId}
          focusHostId={focusHostId}
          onOpenSource={onOpenSource}
          onScrollToY={(y) =>
            scrollRef.current?.scrollTo({ y: Math.max(0, y - spacing.sm), animated: false })
          }
        />
      </ScrollView>
      {keyboard.visible ? null : footer}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  container: { flex: 1, backgroundColor: colors.bgBase },
  topRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.sm
  },
  heading: { fontSize: typography.titleSize, fontWeight: '600', color: colors.textPrimary },
  subtitle: { fontSize: typography.metaSize, color: colors.textMuted },
  list: { flex: 1 }
}))
