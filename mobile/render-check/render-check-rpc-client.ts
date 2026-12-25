import type { RpcClient } from '../src/transport/rpc-client'

/** A connected host's client. A method that `answer` gives undefined for is refused. */
export function createRenderCheckRpcClient(
  answer: (method: string, params: unknown) => unknown
): RpcClient {
  return {
    sendRequest: async (method, params) => {
      const result = answer(method, params)
      return result === undefined
        ? {
            id: method,
            ok: false,
            error: { code: 'not_found', message: `${method} is not part of this check` }
          }
        : { id: method, ok: true, result }
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}
