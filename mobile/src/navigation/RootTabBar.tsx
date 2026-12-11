import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Bot, Inbox, MessageCircle, Monitor } from 'lucide-react-native'
import { useAvatarHostId } from '../avatar/avatar-host-store'
import { useBotsHostId } from '../bots/bot-hosts'
import { useMobileDictationClearance } from '../dictation/mobile-dictation-host-context'
import { useNeedsYouHostId } from '../needs-you/needs-you-capable-hosts'
import { useNeedsYou } from '../needs-you/use-needs-you'
import { triggerSelection } from '../platform/haptics'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

export type RootTab = 'needs-you' | 'avatar' | 'bots' | 'hosts'

const TABS = [
  { tab: 'needs-you', label: 'Needs you', href: '/needs-you', Icon: Inbox },
  { tab: 'avatar', label: 'Avatar', href: '/avatar', Icon: MessageCircle },
  { tab: 'bots', label: 'Bots', href: '/bots', Icon: Bot },
  { tab: 'hosts', label: 'Hosts', href: '/', Icon: Monitor }
] as const

const MAX_BADGE = 99

/**
 * The phone keeps its host-first home unless a paired host offers Needs you, Avatar or Bots.
 * Needs you carries the blocking count across every host in contact.
 */
export function RootTabBar({
  active,
  pairedHostIds
}: {
  active: RootTab
  pairedHostIds: readonly string[]
}) {
  useMobileColorScheme()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const avatarHostId = useAvatarHostId(pairedHostIds)
  const needsYouHostId = useNeedsYouHostId(pairedHostIds)
  const botsHostId = useBotsHostId(pairedHostIds)
  const { view } = useNeedsYou(pairedHostIds, { connect: false })
  const [barHeight, setBarHeight] = useState(0)
  const hidden = avatarHostId === null && needsYouHostId === null && botsHostId === null
  useMobileDictationClearance(hidden ? 0 : barHeight)
  if (hidden) {
    return null
  }
  const tabs = TABS.filter(({ tab }) =>
    tab === 'avatar' ? avatarHostId !== null : tab === 'bots' ? botsHostId !== null : true
  )
  return (
    <View
      style={[styles.bar, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}
      onLayout={(event) => setBarHeight(event.nativeEvent.layout.height)}
      accessibilityRole="tablist"
    >
      {tabs.map(({ tab, label, href, Icon }) => {
        const selected = tab === active
        const tint = selected ? colors.textPrimary : colors.textMuted
        const badge = tab === 'needs-you' && view.count > 0 ? view.count : null
        return (
          <Pressable
            key={tab}
            style={styles.tab}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityValue={badge === null ? undefined : { text: `${badge} waiting` }}
            accessibilityState={{ selected }}
            onPress={() => {
              if (!selected) {
                triggerSelection()
                router.replace(href)
              }
            }}
          >
            <View>
              <Icon size={20} color={tint} />
              {badge !== null ? (
                <View style={styles.badge} testID="root-tab-needs-you-badge">
                  <Text style={styles.badgeLabel}>
                    {badge > MAX_BADGE ? `${MAX_BADGE}+` : badge}
                  </Text>
                </View>
              ) : null}
            </View>
            <Text style={[styles.label, { color: tint }]}>{label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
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
  badge: {
    position: 'absolute',
    top: -6,
    left: 12,
    minWidth: 16,
    paddingHorizontal: 4,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: colors.statusAmber
  },
  badgeLabel: { fontSize: 10, fontWeight: '700', color: colors.bgBase },
  label: { fontSize: typography.metaSize, fontWeight: '600' }
}))
