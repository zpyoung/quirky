import type { ReactNode } from 'react'
import { Modal, Pressable, Text, View } from 'react-native'
import { computerMaintenanceStyles as controls } from '../host-screen/computer-maintenance-styles'
import { useWindowSafeAreaInsets } from '../layout/side-safe-area'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

export function MobileHostToolModal({
  title,
  action,
  onClose,
  children
}: {
  title: string
  action: string
  onClose: () => void
  children: ReactNode
}) {
  useMobileColorScheme()
  const insets = useWindowSafeAreaInsets()
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[styles.surface, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={[controls.row, styles.header]}>
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            style={[controls.heading, styles.heading]}
          >
            {title}
          </Text>
          <Pressable accessibilityRole="button" style={controls.button} onPress={onClose}>
            <Text style={controls.buttonLabel}>{action}</Text>
          </Pressable>
        </View>
        {children}
      </View>
    </Modal>
  )
}

const styles = themedStyleSheet(() => ({
  surface: { flex: 1, backgroundColor: colors.bgBase },
  heading: { flex: 1 },
  header: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm }
}))
