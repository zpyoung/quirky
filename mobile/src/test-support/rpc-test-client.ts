import { vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcFailure, RpcResponse, RpcSuccess } from '../transport/types'

const _meta = { runtimeId: 'runtime-1' }

export function rpcOk(result: unknown): RpcSuccess {
  return { id: '1', ok: true, result, _meta }
}

export function rpcFail(message: string, code = 'error'): RpcFailure {
  return { id: '1', ok: false, error: { code, message }, _meta }
}

type Answer = (method: string, params: unknown) => RpcResponse | Promise<RpcResponse>

/**
 * A connected client whose requests are answered by a function, or by a list of replies in order.
 * A request past the end of the list rejects, so an extra send cannot pass unnoticed.
 */
export function rpcTestClient(answer: Answer | readonly RpcResponse[]) {
  const replies = typeof answer === 'function' ? null : [...answer]
  const respond: Answer = (method, params) => {
    if (typeof answer === 'function') {
      return answer(method, params)
    }
    const next = replies?.shift()
    if (!next) {
      throw new Error(`Unscripted request: ${method}`)
    }
    return next
  }
  return {
    // not async: an extra wrapper would settle later than the reply the suite resolved
    sendRequest: vi.fn<RpcClient['sendRequest']>((method, params) => {
      try {
        return Promise.resolve(respond(method, params))
      } catch (error) {
        return Promise.reject(error)
      }
    }),
    subscribe: vi.fn<RpcClient['subscribe']>(() => () => {}),
    updateTerminalSubscriptionViewport: vi.fn<RpcClient['updateTerminalSubscriptionViewport']>(),
    getState: vi.fn<RpcClient['getState']>(() => 'connected'),
    getReconnectAttempt: vi.fn<RpcClient['getReconnectAttempt']>(() => 0),
    getLastConnectedAt: vi.fn<RpcClient['getLastConnectedAt']>(() => null),
    onStateChange: vi.fn<RpcClient['onStateChange']>(() => () => {}),
    notifyForeground: vi.fn<RpcClient['notifyForeground']>(),
    close: vi.fn<RpcClient['close']>()
  } satisfies RpcClient
}
