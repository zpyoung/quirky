import { z } from 'zod'
import type { PairedResourcePort } from '../../../src/shared/plugins/paired-resource-follower'
import { hostStatusProbe } from '../transport/host-status-probe-operations'
import type { RpcClient } from '../transport/rpc-client'
import { rpcResultOrThrow } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

const CONNECTED_ONLY = { failWhenDisconnected: true }

const acknowledge = rpcResultOrThrow({
  name: 'plugins.live-resource-acknowledge',
  method: 'plugins.liveResources.acknowledge',
  read: rpcResultVariant('live-resource-acknowledged', z.object({ held: z.boolean() }))
})
const release = rpcResultOrThrow({
  name: 'plugins.live-resource-release',
  method: 'plugins.liveResources.release',
  read: rpcResultVariant('live-resource-released', z.object({ released: z.literal(true) }))
})
/** How a stream reports a refusal, among its own messages. */
const streamError = z.object({ type: z.literal('error'), error: z.unknown().optional() })

/** What the shared follower needs, over the phone's own connection. */
export function mobilePairedResourcePort(client: RpcClient): PairedResourcePort {
  return {
    async capabilities() {
      const reply = hostStatusProbe.interpret(
        await hostStatusProbe.request(client, undefined, CONNECTED_ONLY)
      )
      if (!reply.accepted) {
        throw new Error('The host did not say what it supports.')
      }
      return reply.value.capabilities ?? []
    },
    async subscribe(request, { onEvent, onError, onClose }) {
      const stopStream = client.subscribe('plugins.liveResources.subscribe', request, (result) => {
        const failed = streamError.safeParse(result)
        if (failed.success) {
          onError(failed.data.error ?? result)
        } else {
          onEvent(result)
        }
      })
      // The transport would send the old request again. The follower asks with what it holds now.
      const stopWatching = client.onStateChange((state) => state !== 'connected' && onClose())
      return {
        unsubscribe() {
          stopWatching()
          stopStream()
        }
      }
    },
    acknowledge: async (params) =>
      acknowledge.interpret(await acknowledge.request(client, params, CONNECTED_ONLY)),
    release: async (params) =>
      release.interpret(await release.request(client, params, CONNECTED_ONLY))
  }
}
