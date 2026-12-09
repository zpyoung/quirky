import { EventEmitter } from 'node:events'
import type { MessagePort } from 'node:worker_threads'
import { afterEach, expect, it, vi } from 'vitest'
import { superviseUsageProcess } from './usage-process-supervisor'
import {
  USAGE_PROCESS_IDLE_MS,
  USAGE_PROCESS_START_MS,
  USAGE_PROCESS_STOP_MS,
  USAGE_SERVICE_PROTOCOL,
  type UsageBootstrap,
  type UsageDesktopMessage,
  type UsageProcessMessage
} from './usage-service-protocol'

const children: UtilityFixture[] = []

vi.mock('electron', async () => {
  const { MessageChannel } = await import('node:worker_threads')
  return {
    MessageChannelMain: class {
      private readonly channel = new MessageChannel()
      readonly port1 = {
        on: (event: 'close' | 'message', listener: (event?: unknown) => void) => {
          if (event === 'message') {
            this.channel.port1.on('message', (data) => listener({ data }))
          } else {
            this.channel.port1.on('close', listener)
          }
        },
        postMessage: (message: unknown) => this.channel.port1.postMessage(message),
        start: () => this.channel.port1.start(),
        close: () => this.channel.port1.close()
      }
      readonly port2 = this.channel.port2
    },
    utilityProcess: {
      fork() {
        const child = new UtilityFixture()
        children.push(child)
        return child
      }
    }
  }
})
vi.mock('../crash-reporting/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: vi.fn()
}))

class UtilityFixture extends EventEmitter {
  private port?: MessagePort
  private readonly queued: UsageDesktopMessage[] = []
  private waiter?: (message: UsageDesktopMessage) => void
  private exited = false
  bootstrap?: UsageBootstrap

  postMessage(bootstrap: UsageBootstrap, [port]: [MessagePort]): void {
    this.bootstrap = bootstrap
    this.port = port
    port.on('message', (message: UsageDesktopMessage) => {
      if (this.waiter) {
        const waiter = this.waiter
        this.waiter = undefined
        waiter(message)
      } else {
        this.queued.push(message)
      }
    })
  }

  send(message: UsageProcessMessage): void {
    this.port!.postMessage(message)
  }

  async nextMessage(): Promise<UsageDesktopMessage> {
    const first = this.queued.shift()
    if (first) {
      return first
    }
    const { promise, resolve } = Promise.withResolvers<UsageDesktopMessage>()
    this.waiter = resolve
    return promise
  }

  exit(code = 0): void {
    if (!this.exited) {
      this.exited = true
      this.port?.close()
      this.emit('exit', code)
    }
  }

  kill(): void {
    this.exit(1)
  }
}

const bootstrap: UsageBootstrap = {
  protocol: USAGE_SERVICE_PROTOCOL,
  appPath: '/app',
  userDataPath: '/profile',
  version: 'test',
  isPackaged: false
}
const source = { getRepos: () => [], getAllWorktreeMeta: () => ({}) }

afterEach(() => {
  for (const child of children.splice(0)) {
    child.exit()
  }
  vi.useRealTimers()
})

it('starts on demand, keeps an in-flight request alive and waits for idle retirement before restarting', async () => {
  vi.useFakeTimers()
  const usage = superviseUsageProcess(bootstrap, source)
  await vi.advanceTimersByTimeAsync(USAGE_PROCESS_IDLE_MS)
  expect(children).toHaveLength(0)

  const result = usage.call('claudeUsage:getScanState')
  const first = children[0]
  expect(first.bootstrap?.userDataPath).toBe('/profile')
  first.send({ type: 'ready', protocol: USAGE_SERVICE_PROTOCOL })
  const call = await first.nextMessage()
  if (call.type !== 'call') {
    throw new Error(`Expected a call, received ${call.type}`)
  }
  await vi.advanceTimersByTimeAsync(USAGE_PROCESS_IDLE_MS)
  first.send({ type: 'result', id: call.id, value: { enabled: true } })
  await expect(result).resolves.toMatchObject({ enabled: true })

  await vi.advanceTimersByTimeAsync(USAGE_PROCESS_IDLE_MS)
  await expect(first.nextMessage()).resolves.toEqual({ type: 'stop' })
  const resumed = usage.call('museUsage:getScanState')
  expect(children).toHaveLength(1)
  first.exit()
  await Promise.resolve()
  const second = children[1]
  second.send({ type: 'ready', protocol: USAGE_SERVICE_PROTOCOL })
  const next = await second.nextMessage()
  if (next.type !== 'call') {
    throw new Error(`Expected a call, received ${next.type}`)
  }
  second.send({ type: 'result', id: next.id, value: { enabled: false } })
  await expect(resumed).resolves.toMatchObject({ enabled: false })

  const stop = usage.stop()
  await expect(second.nextMessage()).resolves.toEqual({ type: 'stop' })
  await expect(usage.call('codexUsage:getScanState')).rejects.toThrow('stopping')
  await vi.advanceTimersByTimeAsync(USAGE_PROCESS_STOP_MS + 1_000)
  await stop
  expect(children).toHaveLength(2)
})

it('rejects requests on failure and recovers on demand after a crash or startup timeout', async () => {
  vi.useFakeTimers()
  const usage = superviseUsageProcess(bootstrap, source)
  const stalled = expect(usage.call('codexUsage:getSnapshot')).rejects.toThrow('did not start')
  await vi.advanceTimersByTimeAsync(USAGE_PROCESS_START_MS)
  await stalled
  await vi.advanceTimersByTimeAsync(USAGE_PROCESS_IDLE_MS)
  expect(children).toHaveLength(1)

  const interrupted = expect(usage.call('codexUsage:getSnapshot')).rejects.toThrow('disconnected')
  const second = children[1]
  second.send({ type: 'ready', protocol: USAGE_SERVICE_PROTOCOL })
  await second.nextMessage()
  second.exit(1)
  await interrupted

  const retried = usage.call('codexUsage:getScanState')
  const third = children[2]
  third.send({ type: 'ready', protocol: USAGE_SERVICE_PROTOCOL })
  const call = await third.nextMessage()
  if (call.type !== 'call') {
    throw new Error(`Expected a call, received ${call.type}`)
  }
  third.send({ type: 'result', id: call.id, value: { isScanning: false } })
  await expect(retried).resolves.toMatchObject({ isScanning: false })
})
