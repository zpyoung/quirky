import { Worker } from 'node:worker_threads'
import { currentWorkerEntryLayout, resolveWorkerThreadEntryPath } from '../worker-thread-entry-path'
import type { WorkflowIdentity } from './plugin-workflow-store'

export class PluginWorkflowClient {
  private worker?: Worker
  private sequence = 0
  private pending = new Map<number, PromiseWithResolvers<unknown>>()
  constructor(private directory: string) {}
  private open() {
    if (this.worker) {
      return this.worker
    }
    const entry = resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      'plugin-workflow-entry.js'
    )
    const worker = new Worker(entry, { workerData: this.directory, execArgv: [] })
    worker.on('message', ({ id, value, error }: { id: number; value: unknown; error?: string }) => {
      const call = this.pending.get(id)
      this.pending.delete(id)
      if (error) {
        call?.reject(new Error(error))
      } else {
        call?.resolve(value)
      }
    })
    const failed = () => {
      if (this.worker === worker) {
        this.close()
      }
    }
    worker.once('error', failed)
    worker.once('exit', failed)
    this.worker = worker
    worker.unref()
    return worker
  }
  async call(identity: WorkflowIdentity, method: string, input: unknown) {
    if (this.pending.size >= 64) {
      throw new Error('busy')
    }
    if (Buffer.byteLength(JSON.stringify(input ?? null)) > 1024 * 1024) {
      throw new Error('payload_too_large')
    }
    const worker = this.open()
    const id = ++this.sequence
    const promise = Promise.withResolvers<unknown>()
    this.pending.set(id, promise)
    try {
      worker.postMessage({ identity, id, method, input })
      return await promise.promise
    } finally {
      this.pending.delete(id)
    }
  }
  close() {
    const worker = this.worker
    this.worker = undefined
    for (const call of this.pending.values()) {
      call.reject(new Error('outcome_unknown'))
    }
    this.pending.clear()
    void worker?.terminate()
  }
}
