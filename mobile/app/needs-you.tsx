import { useLocalSearchParams } from 'expo-router'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { usePairedAvatarHostId } from '../src/avatar/avatar-host-store'
import { RootTabBar } from '../src/navigation/RootTabBar'
import { useOpenHostStackRoute } from '../src/navigation/use-open-host-stack-route'
import { mobileSessionRouteTarget } from '../src/session/mobile-session-route'
import { NeedsYouScreen } from '../src/needs-you/NeedsYouScreen'
import { colors } from '../src/theme/mobile-theme'

/** The Needs you tab: one list of everything waiting on you across the paired hosts. */
export default function NeedsYouRoute() {
  const { itemId } = useLocalSearchParams<{ itemId?: string }>()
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
      onOpenSource={(target) => openHostStackRoute(target.hostId, mobileSessionRouteTarget(target))}
      footer={<RootTabBar active="needs-you" pairedHostIds={pairedHostIds} />}
    />
  )
}

const styles = StyleSheet.create({
  placeholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgBase
  }
})
