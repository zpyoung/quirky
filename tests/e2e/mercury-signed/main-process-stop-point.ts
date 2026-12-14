import type { ElectronApplication } from '@stablyai/playwright-test'

/** Where to stop the app: the `hit`th time a method whose source starts with `token` is entered,
 *  in a main-process script whose URL contains `/out/main/`. */
export type MainProcessStopPoint = { token: string; hit: number }

// Runs on a worker thread inside the app under test. It debugs the main thread from outside it,
// so the main thread can pause on the breakpoint while this thread ends the process.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const inspector = require('node:inspector')
const session = new inspector.Session()
session.connectToMainThread()
const post = (method, params) =>
  new Promise((resolve, reject) =>
    session.post(method, params ?? {}, (error, result) => (error ? reject(error) : resolve(result)))
  )
const scripts = []
session.on('Debugger.scriptParsed', ({ params }) => scripts.push(params))
session.on('Debugger.paused', ({ params }) => {
  if (params.hitBreakpoints && params.hitBreakpoints.length > 0) {
    process.kill(process.pid, 'SIGKILL')
  }
  void post('Debugger.resume')
})
;(async () => {
  parentPort.postMessage({ phase: 'connected' })
  await post('Debugger.enable')
  parentPort.postMessage({ phase: 'enabled, ' + scripts.length + ' scripts' })
  const found = []
  for (const script of scripts.filter((entry) => entry.url.includes('/out/main/'))) {
    const { scriptSource } = await post('Debugger.getScriptSource', { scriptId: script.scriptId })
    let at = scriptSource.indexOf(workerData.token)
    while (at >= 0) {
      found.push({ script, source: scriptSource, at })
      at = scriptSource.indexOf(workerData.token, at + 1)
    }
  }
  if (found.length !== 1) {
    throw new Error('expected one ' + workerData.token + ' in the main bundle, found ' + found.length)
  }
  parentPort.postMessage({ phase: 'found the stop point' })
  const [{ script, source, at }] = found
  const body = source.indexOf('{', at) + 1
  const before = source.slice(0, body)
  const lineNumber = before.split('\\n').length - 1
  const columnNumber = body - (before.lastIndexOf('\\n') + 1)
  const counter = 'globalThis.__quirkySignedLaneStopHits'
  await post('Debugger.setBreakpoint', {
    location: { scriptId: script.scriptId, lineNumber, columnNumber },
    condition: '(' + counter + ' = (' + counter + ' || 0) + 1) === ' + workerData.hit
  })
  parentPort.postMessage({ armed: true })
})().catch((error) => parentPort.postMessage({ error: String(error && error.stack ? error.stack : error) }))
`

/**
 * Arms a stop point in the app's main process: when it is reached, the isolated app under test is
 * killed there, as a crash or force quit would end it, with every write before it on disk. No
 * product code takes part; it fails if the stop point isn't exactly one place in the main bundle.
 */
export async function armMainProcessStop(
  app: ElectronApplication,
  stop: MainProcessStopPoint
): Promise<void> {
  const outcome = await app.evaluate(
    (_electron, { source, stop, timeoutMs }) =>
      new Promise<{ armed?: boolean; error?: string }>((resolve) => {
        const { Worker } = process.getBuiltinModule('node:worker_threads')
        const worker = new Worker(source, { eval: true, workerData: stop })
        let phase = 'started'
        // a worker that stalls fails the case by name instead of holding it to its timeout
        const deadline = setTimeout(
          () => resolve({ error: `no answer within ${timeoutMs} ms, last at: ${phase}` }),
          timeoutMs
        )
        worker.on('message', (message: { armed?: boolean; error?: string; phase?: string }) => {
          if (message.phase !== undefined) {
            phase = message.phase
            return
          }
          clearTimeout(deadline)
          resolve(message)
        })
        worker.once('error', (error) => {
          clearTimeout(deadline)
          resolve({ error: String(error) })
        })
      }),
    { source: WORKER_SOURCE, stop, timeoutMs: 120_000 }
  )
  if (!outcome.armed) {
    throw new Error(`could not arm the stop point: ${outcome.error ?? 'no answer'}`)
  }
}
