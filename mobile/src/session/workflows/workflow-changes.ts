import type { RpcClient } from '../../transport/rpc-client'

type Listener = (connected: boolean) => void
type WorkflowClient = Pick<RpcClient, 'getState' | 'onStateChange' | 'subscribe'>
const clients = new WeakMap<WorkflowClient, Set<Listener>>()

// Each socket owns a single stream until disconnect, even across chat remounts.
export function watchWorkflows(client: WorkflowClient, listener: Listener) {
  let listeners = clients.get(client)
  if (!listeners) {
    const handlers = new Set<Listener>()
    clients.set(client, handlers)
    listeners = handlers
    let generation = 0
    let stop: (() => void) | undefined
    const notify = (connected: boolean) => {
      for (const fn of handlers) {
        fn(connected)
      }
    }
    const connection = (state: string) => {
      if (state === 'connected') {
        if (!stop) {
          const current = ++generation
          stop = client.subscribe('plugins.workflowChanges', {}, () => {
            if (generation === current) {
              notify(true)
            }
          })
        }
      } else {
        generation++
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
