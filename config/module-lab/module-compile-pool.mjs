import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import { factoryInput } from './factory.mjs'

const maxThreads = 6
const compileWorker = new URL('./module-compile-worker.mjs', import.meta.url)

/**
 * Runs `compile` from transform.mjs on worker threads with the same results and error messages.
 * The threads hold the process open until `close`, which throws if one of them stopped early,
 * because a caller may have treated that module as merely unsupported.
 */
export function createModuleCompilePool(options, worker = compileWorker) {
  const size = Math.max(1, Math.min(maxThreads, availableParallelism() - 1))
  const lanes = []
  let closing = false
  let crash

  function startLane() {
    const thread = new Worker(worker, { workerData: options })
    const lane = { thread, jobs: [] }
    const retire = (error) => {
      if (!closing) {
        crash ??= error
      }
      const index = lanes.indexOf(lane)
      if (index !== -1) {
        lanes.splice(index, 1)
      }
      for (const { reject } of lane.jobs.splice(0)) {
        reject(error)
      }
    }
    thread.on('message', ({ compiled, input, message }) => {
      const { resolve, reject } = lane.jobs.shift()
      if (message === undefined) {
        resolve({ ...compiled, [factoryInput]: input })
      } else {
        reject(new Error(message))
      }
    })
    thread.on('error', retire)
    thread.on('exit', (code) => retire(new Error(`Module compile thread exited with ${code}`)))
    lanes.push(lane)
    return lane
  }

  return {
    compile(id, source) {
      if (closing) {
        return Promise.reject(new Error('Module compile pool is closed'))
      }
      let lane
      for (const candidate of lanes) {
        if (!lane || candidate.jobs.length < lane.jobs.length) {
          lane = candidate
        }
      }
      if (!lane || (lane.jobs.length > 0 && lanes.length < size)) {
        lane = startLane()
      }
      return new Promise((resolve, reject) => {
        lane.jobs.push({ resolve, reject })
        lane.thread.postMessage({ id, source })
      })
    },
    async close() {
      closing = true
      await Promise.all([...lanes].map(({ thread }) => thread.terminate()))
      if (crash) {
        throw crash
      }
    }
  }
}
