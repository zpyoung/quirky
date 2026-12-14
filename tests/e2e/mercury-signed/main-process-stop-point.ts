import type { ElectronApplication } from '@stablyai/playwright-test'
import WebSocket from 'ws'

/** Where to stop the app: the `hit`th time a method whose source starts with `token` is entered,
 *  in a main-process script whose URL contains `/out/main/`. */
export type MainProcessStopPoint = { token: string; hit: number }

/** Where the main process was paused when the fixture app was killed. */
export type MainProcessStopped = { functionName: string; hit: number; argument: unknown }

type Message = { id?: number; method?: string; params?: unknown; result?: unknown; error?: unknown }

const ARM_TIMEOUT_MS = 60_000
const COUNTER = 'globalThis.__quirkySignedLaneStopHits'

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {}
}

/**
 * Stops the isolated app under test where `stop` names, as a crash or force quit would end it,
 * with every write before that point on disk. The test process itself opens a second session on
 * the main process's own loopback inspector, which Playwright launched it with, and sets a
 * conditional breakpoint while the main process is responsive; nothing runs inside the app. When
 * the breakpoint pauses the main thread, the paused frame is read back and only then is the
 * fixture's Electron process killed. Fails by name if the inspector, the stop point or the pause
 * can't be confirmed.
 */
export async function armMainProcessStop(
  app: ElectronApplication,
  stop: MainProcessStopPoint,
  pauseTimeoutMs: number
): Promise<{ stopped: Promise<MainProcessStopped> }> {
  const url = await app.evaluate(() => process.getBuiltinModule('node:inspector').url() ?? null)
  if (url === null) {
    throw new Error('the app under test has no main-process inspector to stop it with')
  }
  const socket = new WebSocket(url)
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve())
    socket.once('error', reject)
  })
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >()
  const listeners: ((message: Message) => void)[] = []
  let nextId = 1
  socket.on('message', (data) => {
    const message: Message = record(JSON.parse(String(data)))
    if (message.id !== undefined) {
      const waiter = pending.get(message.id)
      pending.delete(message.id)
      if (message.error !== undefined) {
        waiter?.reject(new Error(`inspector: ${JSON.stringify(message.error)}`))
      } else {
        waiter?.resolve(message.result)
      }
      return
    }
    for (const listener of listeners) {
      listener(message)
    }
  })
  const send = (method: string, params: object = {}): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve: (value) => resolve(record(value)), reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
  const within = <T>(work: Promise<T>, ms: number, what: string): Promise<T> =>
    Promise.race([
      work,
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms)
      )
    ])

  try {
    const scripts: { scriptId: string; url: string }[] = []
    listeners.push((message) => {
      if (message.method === 'Debugger.scriptParsed') {
        const params = record(message.params)
        if (typeof params.url === 'string' && params.url.includes('/out/main/')) {
          scripts.push({ scriptId: String(params.scriptId), url: params.url })
        }
      }
    })
    const location = await within(
      (async () => {
        await send('Debugger.enable')
        const found: { scriptId: string; lineNumber: number; columnNumber: number }[] = []
        for (const script of scripts) {
          const { scriptSource } = await send('Debugger.getScriptSource', {
            scriptId: script.scriptId
          })
          const source = String(scriptSource)
          for (
            let at = source.indexOf(stop.token);
            at >= 0;
            at = source.indexOf(stop.token, at + 1)
          ) {
            // the first statement of the method's body
            const body = source.indexOf('{', at) + 1
            const before = source.slice(0, body)
            found.push({
              scriptId: script.scriptId,
              lineNumber: before.split('\n').length - 1,
              columnNumber: body - (before.lastIndexOf('\n') + 1)
            })
          }
        }
        if (found.length !== 1) {
          throw new Error(`expected one ${stop.token} in the main bundle, found ${found.length}`)
        }
        return found[0]
      })(),
      ARM_TIMEOUT_MS,
      'finding the stop point'
    )
    const { breakpointId } = await within(
      send('Debugger.setBreakpoint', {
        location,
        condition: `(${COUNTER} = (${COUNTER} || 0) + 1) === ${stop.hit}`
      }),
      ARM_TIMEOUT_MS,
      'setting the breakpoint'
    )
    const stopped = new Promise<MainProcessStopped>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close()
        reject(new Error(`the app never reached ${stop.token} #${stop.hit}`))
      }, pauseTimeoutMs)
      listeners.push((message) => {
        if (message.method !== 'Debugger.paused') {
          return
        }
        const params = record(message.params)
        const hit = Array.isArray(params.hitBreakpoints) ? params.hitBreakpoints : []
        if (!hit.includes(breakpointId)) {
          // not ours: a pause this session didn't ask for must not hold the app
          void send('Debugger.resume').catch(() => {})
          return
        }
        const [frame] = Array.isArray(params.callFrames) ? params.callFrames.map(record) : []
        void send('Debugger.evaluateOnCallFrame', {
          callFrameId: frame?.callFrameId,
          expression: `JSON.stringify({ hit: ${COUNTER}, argument: arguments[0] ?? null })`,
          returnByValue: true
        })
          .then((evaluated) => {
            const read = record(JSON.parse(String(record(evaluated.result).value)))
            clearTimeout(timer)
            app.process().kill('SIGKILL')
            socket.close()
            resolve({
              functionName: String(frame?.functionName ?? ''),
              hit: Number(read.hit),
              argument: read.argument
            })
          })
          .catch((error: unknown) => {
            clearTimeout(timer)
            app.process().kill('SIGKILL')
            socket.close()
            reject(error instanceof Error ? error : new Error(String(error)))
          })
      })
    })
    return { stopped }
  } catch (error) {
    socket.close()
    throw error
  }
}
