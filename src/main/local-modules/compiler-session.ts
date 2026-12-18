import { Worker } from 'node:worker_threads'
import type { LocalModuleBuildInput, LocalModuleGraph } from '../../shared/local-modules/artifacts'

const COMPILE_TIMEOUT_MS = 30_000

type WorkerData = { graph: LocalModuleGraph; packaged: boolean }
type Request = {
  watchId: string
  resolve(value: unknown): void
  reject(error: Error): void
}

export type LocalModuleCompilerSession = {
  request(watchId: string, input: LocalModuleBuildInput): Promise<unknown>
  cancel(watchId: string, error: Error): void
  dispose(error: Error): void
}

export function createCompilerSession(
  path: string,
  workerData: WorkerData
): LocalModuleCompilerSession {
  const queued = new Map<string, { input: LocalModuleBuildInput; result: Request }>()
  let worker: Worker | undefined
  let running: Request | undefined
  let deadline: NodeJS.Timeout | undefined
  let disposed = false

  function disconnect(error: Error): void {
    const previous = worker
    worker = undefined
    clearTimeout(deadline)
    running?.reject(error)
    running = undefined
    for (const { result } of queued.values()) {
      result.reject(error)
    }
    queued.clear()
    void previous?.terminate()
  }

  function start(): Worker {
    const owner = new Worker(path, { workerData, env: {}, execArgv: [] })
    function lost(message: string, cause?: Error): void {
      if (worker === owner) {
        disconnect(new Error(message, { cause }))
      }
    }
    owner.on('message', (reply: unknown) => {
      if (worker !== owner) {
        return
      }
      const result = running
      if (!result) {
        lost('Unexpected response from the local module compiler.')
        return
      }
      running = undefined
      clearTimeout(deadline)
      result.resolve(reply)
      dispatch()
    })
    owner.on('error', (error) =>
      lost(`Local module compiler disconnected: ${error.message}`, error)
    )
    owner.on('messageerror', (error) =>
      lost('Could not read the local module compiler response.', error)
    )
    owner.on('exit', (code) => lost(`Local module compiler disconnected (exit ${code}).`))
    owner.unref()
    return owner
  }

  function dispatch(): void {
    if (running || disposed) {
      return
    }
    const next = queued.values().next().value
    if (!next) {
      return
    }
    queued.delete(next.result.watchId)
    running = next.result
    try {
      worker ??= start()
      deadline = setTimeout(
        () => disconnect(new Error('Local module compilation timed out.')),
        COMPILE_TIMEOUT_MS
      )
      deadline.unref()
      worker.postMessage(next.input)
    } catch (error) {
      disconnect(
        new Error(`Could not start a local module build: ${String(error)}`, { cause: error })
      )
    }
  }

  return {
    request(watchId, input) {
      if (disposed) {
        return Promise.reject(new Error('Local module compiler session was disposed.'))
      }
      const { promise, resolve, reject } = Promise.withResolvers<unknown>()
      queued.set(watchId, { input, result: { watchId, resolve, reject } })
      dispatch()
      return promise
    },
    cancel(watchId, error) {
      queued.get(watchId)?.result.reject(error)
      queued.delete(watchId)
      // A worker still owes one reply; don't attribute it to the next request.
      if (running?.watchId === watchId) {
        running.reject(error)
      }
    },
    dispose(error) {
      disposed = true
      disconnect(error)
    }
  }
}
