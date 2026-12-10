import {
  MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD,
  mobileRuntimeClientCapabilityUpdateParams
} from './mobile-runtime-client-capabilities'
import { isRpcDeliveryUnknown } from './rpc-delivery-ambiguity'
import type { RpcResponse } from './types'

type CapabilityRequest = (method: string, params: unknown) => Promise<RpcResponse>

/**
 * The advisory is one-way and its result is discarded, so an unanswered request says nothing about
 * the link — only a frame that never reached the wire proves the socket cannot carry traffic.
 * Everything else (timeout, mid-flight drop) settles like an explicit rejection: capabilities
 * unavailable, proceed. Rejects for the unsent case alone.
 */
export async function settleMobileRuntimeCapabilities(
  sendRequest: CapabilityRequest,
  clientHostedRows = false
): Promise<void> {
  let response: RpcResponse
  try {
    response = await sendRequest(
      MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD,
      mobileRuntimeClientCapabilityUpdateParams(clientHostedRows)
    )
  } catch (error) {
    if (!isRpcDeliveryUnknown(error)) {
      throw error
    }
    console.warn('[net] mobile capability negotiation unanswered — proceeding', error)
    return
  }
  if (!response.ok) {
    console.warn('[net] mobile capability negotiation unavailable', response.error.code)
  }
}

export function negotiateMobileRuntimeCapabilities(args: {
  sendRequest: CapabilityRequest
  readClientHostedRows?: () => boolean
  current: () => boolean
  onReady: () => void
  onFailure: () => void
}): void {
  const settleLatest = async (): Promise<void> => {
    let clientHostedRows: boolean
    do {
      clientHostedRows = args.readClientHostedRows?.() ?? false
      await settleMobileRuntimeCapabilities(args.sendRequest, clientHostedRows)
    } while (args.current() && (args.readClientHostedRows?.() ?? false) !== clientHostedRows)
  }
  void settleLatest()
    .then(() => {
      if (args.current()) {
        args.onReady()
      }
    })
    .catch((error: unknown) => {
      if (!args.current()) {
        return
      }
      // Why: nothing else force-closes a socket that cannot send before `connected` is published.
      console.warn('[net] mobile capability negotiation could not be sent', error)
      args.onFailure()
    })
}
