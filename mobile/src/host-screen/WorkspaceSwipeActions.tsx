import { useMemo, useState, type ReactNode } from 'react'
import { PanResponder, Pressable, Text, View } from 'react-native'
import { Bell, BellOff, Pin, PinOff } from 'lucide-react-native'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

export function WorkspaceSwipeActions({
  unread,
  pinned,
  onToggleUnread,
  onTogglePin,
  children
}: {
  unread: boolean
  pinned: boolean
  onToggleUnread: () => void
  onTogglePin: () => void
  children: ReactNode
}) {
  useMobileColorScheme()
  const [show, setShow] = useState<'read' | 'pin' | null>(null)
  const responder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_event, gesture) =>
          Math.abs(gesture.dx) >= 18 && Math.abs(gesture.dx) > 2 * Math.abs(gesture.dy),
        onPanResponderRelease: (_event, gesture) => {
          if (Math.abs(gesture.dx) >= 48) {
            setShow((previous) => (previous ? null : gesture.dx > 0 ? 'read' : 'pin'))
          }
        }
      }),
    []
  )
  const leading = show === 'read'
  const label = leading ? (unread ? 'Mark read' : 'Mark unread') : pinned ? 'Unpin' : 'Pin'
  const Icon = leading ? (unread ? BellOff : Bell) : pinned ? PinOff : Pin
  const action = show ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.action}
      onPress={() => {
        setShow(null)
        if (leading) {
          onToggleUnread()
        } else {
          onTogglePin()
        }
      }}
    >
      <Icon color={colors.textPrimary} size={16} />
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  ) : null
  return (
    <View style={styles.row} {...responder.panHandlers}>
      {leading ? action : null}
      <View style={styles.workspace}>{children}</View>
      {show === 'pin' ? action : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  row: { flexDirection: 'row' },
  workspace: { flex: 1, minWidth: 0 },
  action: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    padding: spacing.md,
    backgroundColor: colors.bgRaised
  },
  label: { color: colors.textPrimary, fontSize: typography.metaSize, fontWeight: '600' }
}))
