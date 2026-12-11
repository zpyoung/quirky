import { useRouter } from 'expo-router'
import { AvatarRulesScreen } from '../src/avatar/AvatarRulesScreen'
import { usePairedAvatarHostId } from '../src/avatar/avatar-host-store'
import { useHostClient } from '../src/transport/host-client-hooks'

/** The avatar's standing rules on its host. */
export default function AvatarRulesRoute() {
  const router = useRouter()
  const { hostId } = usePairedAvatarHostId()
  const { client, clientId, state } = useHostClient(hostId ?? undefined)
  return (
    <AvatarRulesScreen
      key={`${hostId}:${clientId}:${state === 'connected'}`}
      client={client}
      connState={state}
      onBack={() => router.back()}
    />
  )
}
