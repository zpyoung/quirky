import { useEffect } from 'react'
import { StyleSheet, View } from 'react-native'
import { useRouter } from 'expo-router'
import { AVATAR_RUNTIME_CAPABILITY } from '../../src/shared/avatar/avatar-capability'
import { AvatarScreen } from '../src/avatar/AvatarScreen'
import { recordAvatarCapability, usePairedAvatarHostId } from '../src/avatar/avatar-host-store'
import { RootTabBar } from '../src/navigation/RootTabBar'
import { colors } from '../src/theme/mobile-theme'
import { useHostClient } from '../src/transport/host-client-hooks'
import { useHostStatusGates } from '../src/transport/host-status-gates'

/** The Avatar tab, bound to the first paired host that runs an avatar; home when none does. */
export default function AvatarRoute() {
  const router = useRouter()
  const { hostId, known, pairedHostIds } = usePairedAvatarHostId()
  const { client, state } = useHostClient(hostId ?? undefined)
  const gates = useHostStatusGates({ hostId: hostId ?? undefined, client, connState: state })

  useEffect(() => {
    if (hostId !== null && gates.statusReadable) {
      recordAvatarCapability(hostId, gates.hostCapabilities.includes(AVATAR_RUNTIME_CAPABILITY))
    }
  }, [hostId, gates.statusReadable, gates.hostCapabilities])

  useEffect(() => {
    if (known && hostId === null) {
      router.replace('/')
    }
  }, [known, hostId, router])

  if (hostId === null) {
    return <View style={styles.placeholder} />
  }
  return (
    <AvatarScreen
      hostId={hostId}
      client={client}
      connState={state}
      hostCapabilities={gates.hostCapabilities}
      pairedHostIds={pairedHostIds}
      onOpenRules={() => router.push('/avatar-rules')}
      onOpenHref={(href) => router.push(href)}
      footer={<RootTabBar active="avatar" pairedHostIds={pairedHostIds} />}
    />
  )
}

const styles = StyleSheet.create({
  placeholder: { flex: 1, backgroundColor: colors.bgBase }
})
