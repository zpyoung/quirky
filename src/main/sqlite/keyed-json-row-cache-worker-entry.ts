import { parentPort, workerData } from 'node:worker_threads'
import { writeKeyedJsonRows, type JsonCacheWrite } from './keyed-json-row-cache'

if (!parentPort) {
  throw new Error('Row cache writes require a worker thread')
}
// SAFETY: the one-shot thread receives the typed job from its in-process launcher.
// oxlint-disable-next-line typescript/consistent-type-assertions
const write = workerData as JsonCacheWrite
parentPort.postMessage(writeKeyedJsonRows(write))
