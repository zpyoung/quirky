import { useContext } from 'react'
import { useHostClient } from './host-client-hooks'
import { WorkspaceServerContext } from './workspace-server-context'

/** `useHostClient` for a workspace screen: its calls run where the workspace does. */
export function useWorkspaceClient(hostId: string | undefined): ReturnType<typeof useHostClient> {
  const host = useHostClient(hostId)
  const server = useContext(WorkspaceServerContext)
  return server === undefined ? host : { ...host, client: server.client, state: server.state }
}
