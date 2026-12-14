import { parentPort, workerData } from 'node:worker_threads'
import { PluginWorkflowStore, type WorkflowIdentity } from './plugin-workflow-store'

const store = new PluginWorkflowStore(String(workerData))
parentPort?.on(
  'message',
  ({
    id,
    identity,
    method,
    input
  }: {
    id: number
    identity: WorkflowIdentity
    method: string
    input: unknown
  }) => {
    try {
      parentPort?.postMessage({ id, value: store.run(identity, method, input) })
    } catch (error) {
      const message =
        error instanceof Error && /^[a-z_]{1,60}$/.test(error.message)
          ? error.message
          : 'workflow_unavailable'
      parentPort?.postMessage({ id, error: message })
    }
  }
)
parentPort?.once('close', () => store.close())
