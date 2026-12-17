import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { parentPort, workerData, type MessagePort } from 'node:worker_threads'
import { pluginWorkerErrorText } from '../plugins/plugin-worker-lifecycle'

export type LocalModuleWorkerData = { path: string; hash: string }
export type LocalModuleWorkerRequest = { id: number; input: unknown }

type LocalModuleWorkerResponse =
  | { type: 'ready' }
  | { type: 'result'; id: number; value: unknown }
  | { type: 'failed'; error: string }

function start(port: MessagePort, data: LocalModuleWorkerData): void {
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
  const send = (message: LocalModuleWorkerResponse): void => port.postMessage(message)
  port.on('message', async ({ id, input }: LocalModuleWorkerRequest) => {
    try {
      const value: unknown = await Reflect.apply(run, undefined, [input])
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
