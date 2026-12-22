import { parentPort, workerData } from 'node:worker_threads'
import { factoryInput, factorySource } from './factory.mjs'
import { compile } from './transform.mjs'

/** Emits the factory here so the main thread reuses it; a failure is raised again there. */
function emitFactory(id, compiled) {
  try {
    factorySource(id, compiled, { boot: true })
  } catch {}
}

parentPort.on('message', ({ id, source }) => {
  try {
    const compiled = compile(id, source, workerData)
    if (compiled.bootable || compiled.kind !== 'root') {
      emitFactory(id, compiled)
    }
    // cloning drops symbol keys, so the factory input travels beside the result
    parentPort.postMessage({ compiled, input: compiled[factoryInput] })
  } catch (error) {
    parentPort.postMessage({ message: error instanceof Error ? error.message : String(error) })
  }
})
