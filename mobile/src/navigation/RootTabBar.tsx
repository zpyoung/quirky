import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MessageCircle, Monitor } from 'lucide-react-native'
import { useAvatarHostId } from '../avatar/avatar-host-store'
import { triggerSelection } from '../platform/haptics'
import { colors, spacing, typography } from '../theme/mobile-theme'

export type RootTab = 'avatar' | 'hosts'

const TABS = [
  { tab: 'avatar', label: 'Avatar', href: '/avatar', Icon: MessageCircle },
  { tab: 'hosts', label: 'Hosts', href: '/', Icon: Monitor }
] as const

/**
 * The phone's top-level tabs, Avatar first, then Hosts. It exists only while a paired host
 * advertises `avatar.v1`; without one the app keeps its host-first home and shows no bar.
 */
export function RootTabBar({
  active,
  pairedHostIds
}: {
  active: RootTab
  pairedHostIds: readonly string[]
}) {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const avatarHostId = useAvatarHostId(pairedHostIds)
  if (avatarHostId === null) {
    return null
  }
  return (
    <View
      style={[styles.bar, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}
      accessibilityRole="tablist"
    >
      {TABS.map(({ tab, label, href, Icon }) => {
        const selected = tab === active
        const tint = selected ? colors.textPrimary : colors.textMuted
        return (
          <Pressable
            key={tab}
            style={styles.tab}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected }}
            onPress={() => {
              if (!selected) {
                triggerSelection()
                router.replace(href)
              }
            }}
          >
            <Icon size={20} color={tint} />
            <Text style={[styles.label, { color: tint }]}>{label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.xs
  },
  label: { fontSize: typography.metaSize, fontWeight: '600' }
})
