import { useCallback, useRef, useState, type ReactNode } from 'react'
import {
  AccessibilityInfo,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  findNodeHandle
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileSourceCopyButton } from './MobileSourceCopyButton'

/**
 * Desktop's `ChatFullSizeButton` on the phone: a wide block with a labelled expand button that
 * opens the same block in a native modal, scrolling on its own both ways, with its copy action.
 * The inline block stays mounted. Back, Escape or Close dismisses it and returns focus to the
 * button.
 */
export function MobileMarkdownFullSize({
  title,
  copyText,
  renderFull,
  children
}: {
  /** What the block is, for the modal's header. */
  title: string
  /** The block's source, when it has one to copy. */
  copyText?: string
  /** The block again, drawn when the modal opens. */
  renderFull: () => ReactNode
  /** The block as it draws inline. */
  children: ReactNode
}): React.JSX.Element {
  useMobileColorScheme()
  const [open, setOpen] = useState(false)
  const trigger = useRef<View | null>(null)
  const close = useCallback(() => {
    setOpen(false)
    // after the modal hands the screen back, so the reader lands where they left
    setTimeout(() => {
      const button = trigger.current
      const node: unknown = button
      if (Platform.OS === 'web') {
        if (typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) {
          node.focus()
        }
        return
      }
      const tag = button ? findNodeHandle(button) : null
      if (tag !== null) {
        AccessibilityInfo.setAccessibilityFocus(tag)
      }
    }, 0)
  }, [])
  return (
    <View style={styles.frame}>
      {children}
      <Pressable
        ref={trigger}
        style={styles.expand}
        onPress={() => setOpen(true)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Open full size"
      >
        <Text style={styles.glyph} aria-hidden>
          ⤢
        </Text>
      </Pressable>
      {open ? (
        <Modal visible animationType="slide" onRequestClose={close}>
          <FullSizeSheet title={title} copyText={copyText} onClose={close}>
            {renderFull()}
          </FullSizeSheet>
        </Modal>
      ) : null}
    </View>
  )
}

function FullSizeSheet({
  title,
  copyText,
  onClose,
  children
}: {
  title: string
  copyText: string | undefined
  onClose: () => void
  children: ReactNode
}): React.JSX.Element {
  const insets = useSafeAreaInsets()
  return (
    <View style={[styles.sheet, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.header}>
        <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
          {title}
        </Text>
        {copyText ? (
          <MobileSourceCopyButton text={copyText} accessibilityLabel="Copy code" />
        ) : null}
        <Pressable
          onPress={onClose}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Close full size"
        >
          <Text style={styles.close} aria-hidden>
            ✕
          </Text>
        </Pressable>
      </View>
      <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
        <ScrollView horizontal showsHorizontalScrollIndicator>
          {children}
        </ScrollView>
      </ScrollView>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  frame: {
    position: 'relative'
  },
  expand: {
    position: 'absolute',
    top: spacing.xs,
    right: spacing.xs,
    padding: spacing.xs,
    borderRadius: 6,
    backgroundColor: colors.bgRaised
  },
  glyph: {
    fontSize: 13,
    lineHeight: 14,
    color: colors.textMuted
  },
  close: {
    fontSize: 18,
    color: colors.textSecondary
  },
  sheet: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  title: {
    flex: 1,
    fontSize: typography.bodySize,
    color: colors.textPrimary
  },
  body: {
    flex: 1
  },
  bodyContent: {
    padding: spacing.lg
  }
}))
