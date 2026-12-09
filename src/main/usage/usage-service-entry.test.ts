import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel, Worker } from 'node:worker_threads'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import {
  USAGE_SERVICE_ENTRY_FILENAME,
  USAGE_SERVICE_PROTOCOL,
  type UsageDesktopMessage,
  type UsageProcessMessage
} from './usage-service-protocol'

function nextMessage(port: MessageChannel['port1']): Promise<UsageProcessMessage> {
  const next = Promise.withResolvers<UsageProcessMessage>()
  port.once('message', next.resolve)
  return next.promise
}

function startEntry(filename: string, directory: string) {
  const { port1, port2 } = new MessageChannel()
  const worker = new Worker(
    `
    const { parentPort, workerData } = require('node:worker_threads')
    process.parentPort = {
      once(event, listener) {
        parentPort.once(event, ({ data, port }) => listener({
          data,
          ports: [{
            start: () => port.start(),
            postMessage: (message) => port.postMessage(message),
            on: (name, callback) => port.on(name, name === 'message'
              ? (data) => callback({ data }) : callback)
          }]
        }))
      }
    }
    require(workerData)
  `,
    { eval: true, workerData: filename }
  )
  const exit = Promise.withResolvers<number>()
  worker.once('exit', exit.resolve)
  worker.once('error', exit.reject)
  const ready = Promise.race([
    nextMessage(port1),
    exit.promise.then((code) => {
      throw new Error(`Usage entry exited before readiness (${code})`)
    })
  ])
  const send = (message: UsageDesktopMessage): void => port1.postMessage(message)
  worker.postMessage(
    {
      data: {
        protocol: USAGE_SERVICE_PROTOCOL,
        userDataPath: directory,
        appPath: directory,
        version: 'test',
        isPackaged: false
      },
      port: port2
    },
    [port2]
  )
  return { worker, exited: exit.promise, ready, port: port1, send }
}

it('boots the usage entry without Electron APIs and preserves accepted cache writes across retirement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-usage-entry-'))
  const filename = join(directory, USAGE_SERVICE_ENTRY_FILENAME)
  const instances: ReturnType<typeof startEntry>[] = []
  try {
    await build({
      entryPoints: [join(__dirname, 'usage-service-entry.ts')],
      outfile: filename,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron']
    })
    const first = startEntry(filename, directory)
    instances.push(first)
    await expect(first.ready).resolves.toMatchObject({ type: 'ready' })
    first.send({ type: 'call', id: 1, method: 'museUsage:setEnabled', params: { enabled: true } })
    first.send({ type: 'stop' })
    await expect(first.exited).resolves.toBe(0)

    const second = startEntry(filename, directory)
    instances.push(second)
    await expect(second.ready).resolves.toMatchObject({ type: 'ready' })
    const state = nextMessage(second.port)
    second.send({ type: 'call', id: 2, method: 'museUsage:getScanState', params: undefined })
    await expect(state).resolves.toMatchObject({ type: 'result', id: 2, value: { enabled: true } })
    second.send({ type: 'stop' })
    await expect(second.exited).resolves.toBe(0)
  } finally {
    await Promise.all(
      instances.map(async ({ worker, port }) => {
        port.close()
        await worker.terminate()
      })
    )
    await rm(directory, { recursive: true, force: true })
  }
})
