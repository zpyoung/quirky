import { useLocalSearchParams, useRouter } from 'expo-router'
import { ActivityIndicator, View } from 'react-native'
import { usePairedAvatarHostId } from '../src/avatar/avatar-host-store'
import { RootTabBar } from '../src/navigation/RootTabBar'
import { useOpenHostStackRoute } from '../src/navigation/use-open-host-stack-route'
import { mobileSessionRouteTarget } from '../src/session/mobile-session-route'
import { NeedsYouScreen } from '../src/needs-you/NeedsYouScreen'
import { needsYouSourceHref } from '../src/needs-you/needs-you-source-target'
import { colors } from '../src/theme/mobile-theme'
import { themedStyleSheet } from '../src/theme/themed-styles'
import { useMobileColorScheme } from '../src/theme/use-mobile-color-scheme'

/** The Needs you tab: one list of everything waiting on you across the paired hosts. */
export default function NeedsYouRoute() {
  useMobileColorScheme()
  const router = useRouter()
  const { itemId, hostId } = useLocalSearchParams<{ itemId?: string; hostId?: string }>()
  const { known, pairedHostIds } = usePairedAvatarHostId()
  const openHostStackRoute = useOpenHostStackRoute()

  if (!known) {
    return (
      <View style={styles.placeholder}>
        <ActivityIndicator size="small" color={colors.textSecondary} />
      </View>
    )
  }
  return (
    <NeedsYouScreen
      pairedHostIds={pairedHostIds}
      focusItemId={typeof itemId === 'string' && itemId !== '' ? itemId : null}
      focusHostId={typeof hostId === 'string' ? hostId : null}
      onOpenSource={(target) => {
        switch (target.kind) {
          case 'workspace':
            openHostStackRoute(target.hostId, mobileSessionRouteTarget(target))
            break
          case 'workstream':
            openHostStackRoute(target.hostId, {
              name: '[hostId]/workstream/[workstreamId]',
              params: {
                hostId: target.hostId,
                workstreamId: target.workstreamId,
                ...(target.name === undefined ? {} : { name: target.name })
              }
            })
            break
          case 'item':
            router.push(needsYouSourceHref(target))
            break
        }
      }}
      footer={<RootTabBar active="needs-you" pairedHostIds={pairedHostIds} />}
    />
  )
}

const styles = themedStyleSheet(() => ({
  placeholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgBase
  }
}))
