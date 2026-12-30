import { useState, type ComponentProps } from 'react'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAvatarHostId } from '../avatar/avatar-host-store'
import { useBotsHostId } from '../bots/bot-hosts'
import { useMobileDictationClearance } from '../dictation/mobile-dictation-host-context'
import { useNeedsYouHostId } from '../needs-you/needs-you-capable-hosts'
import { useNeedsYou } from '../needs-you/use-needs-you'
import { triggerSelection } from '../platform/haptics'
import { RootTabBarView } from './RootTabBarView'

export type RootTab = ComponentProps<typeof RootTabBarView>['active']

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
  return (
    <RootTabBarView
      active={active}
      hasAvatar={avatarHostId !== null}
      hasBots={botsHostId !== null}
      needsYouCount={view.count}
      bottomInset={insets.bottom}
      onOpen={(href) => {
        triggerSelection()
        router.replace(href)
      }}
      onHeight={setBarHeight}
    />
  )
}
