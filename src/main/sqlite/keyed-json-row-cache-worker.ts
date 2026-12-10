import { Worker } from 'node:worker_threads'
import { currentWorkerEntryLayout, resolveWorkerThreadEntryPath } from '../worker-thread-entry-path'
import { QUIRKYD_KEYED_JSON_CACHE_WORKER_ENTRY } from '../../shared/quirkyd-artifacts'
import type { JsonCacheWrite, JsonCacheWriteResult } from './keyed-json-row-cache'

export async function writeKeyedJsonRowsInBackground(
  write: JsonCacheWrite,
  path = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    QUIRKYD_KEYED_JSON_CACHE_WORKER_ENTRY
  )
): Promise<JsonCacheWriteResult> {
  const { promise, resolve, reject } = Promise.withResolvers<JsonCacheWriteResult>()
  const worker = new Worker(path, { workerData: write, execArgv: [] })
  let result: JsonCacheWriteResult | undefined
  let failure: Error | undefined
  worker.once('message', (value: JsonCacheWriteResult) => {
    result = value
  })
  worker.once('error', (error) => {
    failure = error
  })
  worker.once('exit', (code) => {
    if (!failure && code === 0 && result) {
      resolve(result)
    } else {
      reject(failure ?? new Error(`Row cache writer exited without completion (${code})`))
    }
  })
  return promise
}
