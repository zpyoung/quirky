import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { parentPort, workerData, type MessagePort } from 'node:worker_threads'
import { pluginWorkerErrorText } from '../plugins/plugin-worker-lifecycle'

export type FontWorkerData = { path: string; hash: string }
export type FontWorkerRequest = { id: number; values: string[] }

type FontWorkerResponse =
  | { type: 'ready' }
  | { type: 'result'; id: number; value: unknown }
  | { type: 'failed'; error: string }

function start(port: MessagePort, data: FontWorkerData): void {
  const { path, hash } = data
  if (createHash('sha256').update(readFileSync(path)).digest('hex') !== hash) {
    throw new Error('Worker file hash mismatch')
  }
  const implementation: unknown = createRequire(path)(path)
  if (
    !implementation ||
    typeof implementation !== 'object' ||
    Object.keys(implementation).length !== 1 ||
    !Object.hasOwn(implementation, 'run') ||
    !('run' in implementation) ||
    typeof implementation.run !== 'function'
  ) {
    throw new Error('Worker file must provide exactly one run function')
  }
  const run = implementation.run
  const send = (message: FontWorkerResponse): void => port.postMessage(message)
  port.on('message', async ({ id, values }: FontWorkerRequest) => {
    try {
      const value: unknown = await Reflect.apply(run, undefined, [values])
      send({ type: 'result', id, value })
    } catch (error) {
      send({ type: 'failed', error: pluginWorkerErrorText(error).slice(0, 1_024) })
    }
  })
  send({ type: 'ready' })
}

const data: unknown = workerData
if (
  !parentPort ||
  !data ||
  typeof data !== 'object' ||
  !('path' in data) ||
  typeof data.path !== 'string' ||
  !('hash' in data) ||
  typeof data.hash !== 'string'
) {
  throw new Error('Missing local module worker configuration')
}
start(parentPort, { path: data.path, hash: data.hash })
