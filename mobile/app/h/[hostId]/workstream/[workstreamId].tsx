import { useLocalSearchParams } from 'expo-router'
import { useOptionalHostProtocolGates } from '../../../../src/components/host-protocol-gates-context'
import { WorkstreamDashboardScreen } from '../../../../src/fork-workstreams/WorkstreamDashboardScreen'
import { firstParam } from '../../../../src/navigation/route-param-reader'
import { useRouteHandoff } from '../../../../src/navigation/route-handoff'
import { useHostClient } from '../../../../src/transport/host-client-hooks'

const NO_CAPABILITIES: readonly string[] = []

/** The condensed workstream dashboard: status, decisions waiting on you, and the liaison chat. */
export default function WorkstreamDashboardRoute() {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    workstreamId?: string | string[]
    name?: string | string[]
  }>()
  const router = useRouteHandoff()
  const hostId = firstParam(params.hostId)
  const { client, state } = useHostClient(hostId)
  const hostCapabilities = useOptionalHostProtocolGates()?.hostCapabilities ?? NO_CAPABILITIES
  return (
    <WorkstreamDashboardScreen
      client={client}
      connState={state}
      hostId={hostId}
      hostCapabilities={hostCapabilities}
      workstreamId={firstParam(params.workstreamId)}
      title={firstParam(params.name) || 'Workstream'}
      onBack={() => router.back()}
    />
  )
}
