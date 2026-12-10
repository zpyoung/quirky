import { AsyncLocalStorage } from 'node:async_hooks'
import type { RpcCallerIdentity } from './rpc-caller-identity'

// Lets code far below a handler tell an agent's CLI call from a person's relayed input.
type RpcCallerTransport = {
  clientKind?: 'mobile' | 'runtime'
  clientCapabilities?: readonly string[]
}

const activeCaller = new AsyncLocalStorage<{
  caller: RpcCallerIdentity | undefined
  transport?: RpcCallerTransport
}>()

export function runWithActiveRpcCaller<T>(
  caller: RpcCallerIdentity | undefined,
  run: () => T,
  transport?: RpcCallerTransport
): T {
  return activeCaller.run({ caller, transport }, run)
}

/** The caller of the RPC handler this code runs under; undefined outside any handler. */
export function getActiveRpcCaller(): RpcCallerIdentity | undefined {
  return activeCaller.getStore()?.caller
}

export function getActiveRpcCallerTransport(): RpcCallerTransport | undefined {
  return activeCaller.getStore()?.transport
}
