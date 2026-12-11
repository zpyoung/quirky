import { Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { usePairedAvatarHostId } from '../src/avatar/avatar-host-store'
import { useBotsHostId } from '../src/bots/bot-hosts'
import { MobileBotsScreen } from '../src/bots/MobileBotsScreen'
import { RootTabBar } from '../src/navigation/RootTabBar'
import { colors, spacing } from '../src/theme/mobile-theme'
import { useMobileColorScheme } from '../src/theme/use-mobile-color-scheme'
import { useHostClient } from '../src/transport/host-client-hooks'

export default function BotsRoute() {
  useMobileColorScheme()
  const { pairedHostIds } = usePairedAvatarHostId()
  const hostId = useBotsHostId(pairedHostIds)
  const { client, state } = useHostClient(hostId ?? undefined)
  const insets = useSafeAreaInsets()
  const footer = <RootTabBar active="bots" pairedHostIds={pairedHostIds} />
  if (hostId === null) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bgBase, paddingTop: insets.top }}>
        <Text style={{ flex: 1, color: colors.textSecondary, padding: spacing.lg }}>
          Connect to a paired Mac that supports Bots.
        </Text>
        {footer}
      </View>
    )
  }
  return (
    <MobileBotsScreen
      key={hostId}
      hostId={hostId}
      client={client}
      connected={state === 'connected'}
      footer={footer}
    />
  )
}
