import type { RpcClient } from '../../transport/rpc-client'

type Listener = (connected: boolean) => void
const clients = new WeakMap<RpcClient, Set<Listener>>()

// Each socket owns a single stream until disconnect, even across chat remounts.
export function watchWorkflows(client: RpcClient, listener: Listener) {
  let listeners = clients.get(client)
  if (!listeners) {
    const handlers = new Set<Listener>()
    clients.set(client, handlers)
    listeners = handlers
    let stop: (() => void) | undefined
    const notify = (connected: boolean) => {
      for (const fn of handlers) {
        fn(connected)
      }
    }
    const connection = (state: string) => {
      if (state === 'connected') {
        if (!stop) {
          stop = client.subscribe('plugins.workflowChanges', {}, () => notify(true))
        }
      } else {
        stop?.()
        stop = undefined
        notify(false)
      }
    }
    client.onStateChange(connection)
    connection(client.getState())
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
