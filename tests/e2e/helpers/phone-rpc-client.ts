import type { RpcClient } from '../../../mobile/src/transport/rpc-client'
import type { RpcResponse } from '../../../mobile/src/transport/types'
import type { PairedMobileClient, PairedMobileSocket } from './paired-mobile-client'

const REPLY_TIMEOUT_MS = 30_000
const REPLY_POLL_MS = 20

/**
 * The phone app's client over one real paired socket that a test can drop and bring back. The
 * client object stays the same across a reconnect, as the app's does.
 */
export async function openPhoneRpcClient(phone: PairedMobileClient) {
  let socket: PairedMobileSocket | null = null
  let sequence = 0

  const sendRequest = async (method: string, params?: unknown): Promise<RpcResponse> => {
    const sentOn = socket
    if (!sentOn) {
      throw new Error(`Not connected: ${method}`)
    }
    sequence += 1
    const id = `phone-rpc-${sequence}`
    sentOn.send(id, method, params ?? null)
    const deadline = Date.now() + REPLY_TIMEOUT_MS
    while (socket === sentOn && Date.now() < deadline) {
      const frame = sentOn.frames.find((candidate) => candidate.id === id)
      if (frame) {
        return frame.ok
          ? { id, ok: true, result: frame.result }
          : { id, ok: false, error: { code: frame.error?.code ?? 'unknown', message: '' } }
      }
      await new Promise((resolve) => setTimeout(resolve, REPLY_POLL_MS))
    }
    throw new Error(`Connection closed: ${method}`)
  }

  const client: RpcClient = {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => (socket ? 'connected' : 'reconnecting'),
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  const connect = async (): Promise<void> => {
    socket = await phone.openSocket()
  }
  await connect()
  return {
    client,
    connect,
    disconnect: () => {
      socket?.close()
      socket = null
    }
  }
}
