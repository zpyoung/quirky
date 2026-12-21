import { parentPort, workerData } from 'node:worker_threads'
import { factoryInput } from './factory.mjs'
import { compile } from './transform.mjs'

parentPort.on('message', ({ id, source }) => {
  try {
    const compiled = compile(id, source, workerData)
    // cloning drops symbol keys, so the factory input travels beside the result
    parentPort.postMessage({ compiled, input: compiled[factoryInput] })
  } catch (error) {
    parentPort.postMessage({ message: error instanceof Error ? error.message : String(error) })
  }
})
