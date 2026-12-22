import { useContext, useEffect, useState } from 'react'
import type { RpcClient } from '../transport/rpc-client'
import { startRuntimeStatusProbe } from '../transport/runtime-status-probe'
import { WorkspaceServerContext } from '../transport/workspace-server-context'

/** The name of the server a relayed chat runs on, as that server gives it, or null while it has
 *  given none. Undefined for a chat the paired desktop doesn't relay. */
export function useMobileRelayedHostName(): string | null | undefined {
  const server = useContext(WorkspaceServerContext)
  const client = server?.client ?? null
  const connected = server?.state === 'connected'
  const [read, setRead] = useState<{ client: RpcClient; name: string | null } | null>(null)
  useEffect(() => {
    if (!client || !connected) {
      return
    }
    return startRuntimeStatusProbe(client, (status) =>
      setRead({ client, name: status?.machineName?.trim() || null })
    )
  }, [client, connected])
  if (!server) {
    return undefined
  }
  return read && read.client === client ? read.name : null
}

/** What a sentence calls the host a chat runs on; null where it must name none. */
export function useMobileChatHostName(pairedHostName: string): string | null {
  const relayed = useMobileRelayedHostName()
  return relayed === undefined ? pairedHostName : relayed
}
