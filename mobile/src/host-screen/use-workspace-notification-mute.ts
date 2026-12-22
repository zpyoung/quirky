import { useEffect, useState } from 'react'
import { z } from 'zod'
import type { RpcClient } from '../transport/rpc-client'
import { rpcResultOrThrow } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

const workspaceMutes = z.object({
  ui: z.object({ notificationsMutedByWorktree: z.record(z.string(), z.boolean()).optional() })
})

const readMutes = rpcResultOrThrow({
  name: 'ui.workspace-notification-mutes',
  method: 'ui.get',
  read: rpcResultVariant('workspace-notification-mutes', workspaceMutes)
})

const writeMute = rpcResultOrThrow({
  name: 'ui.set-workspace-notification-mute',
  method: 'ui.set',
  read: rpcResultVariant('workspace-notifications-muted', workspaceMutes)
})

export function useWorkspaceNotificationMute(
  client: RpcClient | null,
  workspaceId: string | undefined
) {
  const [state, setState] = useState<{
    client: RpcClient
    workspaceId: string
    muted: boolean
  } | null>(null)
  useEffect(() => {
    if (!client || !workspaceId) {
      return
    }
    let current = true
    void readMutes
      .request(client)
      .then((reply) => {
        if (current) {
          const mutes = readMutes.interpret(reply).ui.notificationsMutedByWorktree
          setState({ client, workspaceId, muted: mutes?.[workspaceId] === true })
        }
      })
      .catch(() => {
        if (current) {
          setState(null)
        }
      })
    return () => {
      current = false
    }
  }, [client, workspaceId])

  const current =
    state && state.client === client && state.workspaceId === workspaceId ? state : null
  return {
    muted: current?.muted,
    async toggle() {
      if (!current) {
        return
      }
      writeMute.interpret(
        await writeMute.request(
          current.client,
          {
            workspaceNotificationMute: { workspaceId: current.workspaceId, muted: !current.muted }
          },
          { failWhenDisconnected: true }
        )
      )
    }
  }
}
