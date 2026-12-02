import { useLocalSearchParams } from 'expo-router'
import { WorkstreamDocsScreen } from '../../../../src/fork-workstreams/WorkstreamDocsScreen'
import { firstParam } from '../../../../src/navigation/route-param-reader'
import { useRouteHandoff } from '../../../../src/navigation/route-handoff'
import { useHostClient } from '../../../../src/transport/host-client-hooks'

/** Read-only brief, plan and log of a workstream; the record lives on the paired desktop. */
export default function WorkstreamDocsRoute() {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    workstreamId?: string | string[]
    name?: string | string[]
  }>()
  const router = useRouteHandoff()
  const { client } = useHostClient(firstParam(params.hostId))
  return (
    <WorkstreamDocsScreen
      client={client}
      workstreamId={firstParam(params.workstreamId)}
      title={firstParam(params.name) || 'Workstream docs'}
      onBack={() => router.back()}
    />
  )
}
