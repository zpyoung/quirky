import { RpcClientProvider } from '../transport/client-context.web'
import type { BridgePortPair } from '../mobile-web-shell/bridge/bridge-port-pair-test-harness'
import { mountTree } from '../test-support/mounted-react'

/** Mounts a seam's hook in a page wired to the shell and returns what the first render got. */
export async function mountInShell<Seam>(pair: BridgePortPair, useSeam: () => Seam): Promise<Seam> {
  await pair.flush()
  const renders: Seam[] = []
  function Screen(): null {
    renders.push(useSeam())
    return null
  }
  mountTree(
    <RpcClientProvider client={pair.client}>
      <Screen />
    </RpcClientProvider>
  )
  const [seam] = renders
  if (seam === undefined) {
    throw new Error('nothing mounted')
  }
  return seam
}

/** The pair delivers on microtasks, so a call the page makes needs the lanes drained under it. */
export async function settle<Value>(pair: BridgePortPair, work: Promise<Value>): Promise<Value> {
  const settled = work.then(
    (value) => () => value,
    (error: unknown) => () => {
      throw error
    }
  )
  await pair.flush()
  return (await settled)()
}

/** The real hooks reach the Expo runtime, which a `.web` suite does not have. */
export function disconnectedHostClientHooks() {
  return {
    useDisconnectHostClient: () => () => {},
    useForceReconnect: () => null,
    useForgetHostClient: () => () => {},
    useHostClient: () => ({ client: null, clientId: null, state: 'disconnected' }),
    usePrimeHosts: () => () => {},
    useRefreshHostClient: () => () => {}
  }
}
