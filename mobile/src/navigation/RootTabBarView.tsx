import { Pressable, Text, View } from 'react-native'
import { Bot, Inbox, MessageCircle, Monitor } from 'lucide-react-native'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

const TABS = [
  { tab: 'needs-you', label: 'Needs you', href: '/needs-you', Icon: Inbox },
  { tab: 'avatar', label: 'Avatar', href: '/avatar', Icon: MessageCircle },
  { tab: 'bots', label: 'Bots', href: '/bots', Icon: Bot },
  { tab: 'hosts', label: 'Hosts', href: '/', Icon: Monitor }
] as const

type RootTab = (typeof TABS)[number]['tab']
type RootTabHref = (typeof TABS)[number]['href']
const MAX_BADGE = 99

export function RootTabBarView({
  active,
  hasAvatar,
  hasBots,
  needsYouCount,
  bottomInset,
  onOpen,
  onHeight
}: {
  active: RootTab
  hasAvatar: boolean
  hasBots: boolean
  needsYouCount: number
  bottomInset: number
  onOpen: (href: RootTabHref) => void
  onHeight?: (height: number) => void
}) {
  useMobileColorScheme()
  return (
    <View
      style={[styles.bar, { paddingBottom: Math.max(bottomInset, spacing.sm) }]}
      onLayout={onHeight ? (event) => onHeight(event.nativeEvent.layout.height) : undefined}
      accessibilityRole="tablist"
    >
      {TABS.map(({ tab, label, href, Icon }) => {
        if ((tab === 'avatar' && !hasAvatar) || (tab === 'bots' && !hasBots)) {
          return null
        }
        const selected = tab === active
        const tint = selected ? colors.textPrimary : colors.textMuted
        const badge = tab === 'needs-you' && needsYouCount > 0 ? needsYouCount : null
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
                onOpen(href)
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
