import { EventEmitter } from 'node:events'
import type * as NodeFs from 'node:fs'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acknowledgeWatcherSubscribe, FakeWatcherChild } from './parcel-watcher-process-test-child'
import type { HostToWatcherMessage } from './parcel-watcher-process-protocol'

const { spawnMock, forkMock, accessMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  forkMock: vi.fn(),
  accessMock: vi.fn()
}))
vi.mock('@quirky/process-host', () => ({ spawnProcess: spawnMock }))
vi.mock('node:child_process', () => ({ fork: forkMock }))
vi.mock('node:fs/promises', () => ({ access: accessMock }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  return {
    ...fs,
    existsSync: (path: Parameters<typeof fs.existsSync>[0]) =>
      path === '/watcher.js' || fs.existsSync(path)
  }
})
vi.mock('./parcel-watcher-entry-path', () => ({
  getWatcherProcessEntryPath: () => '/watcher.js',
  watcherProcessEntryExists: () => true
}))
vi.mock('./parcel-watcher-canary-directory', () => ({
  createWatcherCanaryDirectory: () => '/canary',
  removeWatcherCanaryDirectory: () => null
}))

import { WatcherProcessSupervisor } from './parcel-watcher-process-supervisor'

class Sidecar extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  sent: HostToWatcherMessage[] = []
  kill = vi.fn(() => {
    this.exit(null, 'SIGTERM')
    this.close()
    return true
  })

  constructor() {
    super()
    this.stdin.setEncoding('utf8').on('data', (frame: string) => {
      // SAFETY: each test write is a single NDJSON command from sendToWatcherChild.
      this.sent.push(JSON.parse(frame) as HostToWatcherMessage)
    })
  }

  sendFrame(frame: object): void {
    this.stdout.write(`${JSON.stringify(frame)}\n`)
  }

  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code
    this.signalCode = signal
    this.stdin.end()
    this.emit('exit', code, signal)
  }

  close(): void {
    this.stdout.end()
    this.stderr.end()
    this.emit('close', this.exitCode, this.signalCode)
  }
}

let supervisor: WatcherProcessSupervisor

beforeEach(() => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
  vi.stubEnv('QUIRKY_SIDECAR_BIN', '/bundle/quirky-sidecar')
  vi.stubEnv('QUIRKY_USE_RUST_WATCHER', undefined)
  supervisor = new WatcherProcessSupervisor({ useInProcessVitestFallback: false })
  spawnMock.mockImplementation(() => new Sidecar())
})

afterEach(() => {
  supervisor.resetForTest()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('native watcher supervision', () => {
  it('drains split NDJSON frames before replaying onto Rust after a planned stall restart', async () => {
    const first = new Sidecar()
    const replacement = new Sidecar()
    spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(replacement)
    const callback = vi.fn()
    const onOverflow = vi.fn()
    const onInterruption = vi.fn()
    const firstWatch = supervisor.subscribe('/first', callback, {}, { onOverflow, onInterruption })
    const id = first.sent[0].id
    first.sendFrame({ op: 'subscribed', id })
    await firstWatch

    first.exit(2)
    const nextWatch = supervisor.subscribe('/second', vi.fn(), {})
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(onInterruption).not.toHaveBeenCalled()

    const events = [{ type: 'update', path: '/first/😀\u2028tail.txt' }]
    const bytes = Buffer.from(`${JSON.stringify({ op: 'events', id, events })}\n`)
    const split = bytes.indexOf(Buffer.from('😀')) + 1
    first.stdout.write(bytes.subarray(0, split))
    first.stdout.write(bytes.subarray(split))
    first.sendFrame({ op: 'overflow', id })
    first.close()

    expect(callback).toHaveBeenCalledWith(null, events)
    expect(onOverflow).toHaveBeenCalledTimes(1)
    expect(replacement.sent).toMatchObject([
      { op: 'subscribe', id, dir: '/first' },
      { op: 'subscribe', dir: '/second' }
    ])
    for (const command of replacement.sent) {
      replacement.sendFrame({ op: 'subscribed', id: command.id })
    }
    await nextWatch
    expect(onInterruption).toHaveBeenCalledTimes(1)
    expect(forkMock).not.toHaveBeenCalled()
  })

  it.each(['crash', 'spawn-error'] as const)(
    'replays a pending subscription onto the Node fallback after %s',
    async (failure) => {
      const child = new Sidecar()
      const fallback = new FakeWatcherChild()
      spawnMock.mockReturnValueOnce(child)
      forkMock.mockReturnValueOnce(fallback)
      const onInterruption = vi.fn()
      const pending = supervisor.subscribe('/root', vi.fn(), {}, { onInterruption })

      if (failure === 'crash') {
        child.exit(null, 'SIGSEGV')
      } else {
        child.kill.mockReturnValueOnce(false)
        child.emit('error', new Error('sidecar could not start'))
      }
      child.close()
      await vi.waitFor(() =>
        expect(fallback.sent[0]).toMatchObject({ op: 'subscribe', dir: '/root' })
      )
      acknowledgeWatcherSubscribe(fallback)
      await pending
      expect(onInterruption).toHaveBeenCalledOnce()
    }
  )

  it('sends unsubscribe over stdin and reuses Rust after host-requested teardown', async () => {
    const child = new Sidecar()
    const nextChild = new Sidecar()
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(nextChild)
    const first = supervisor.subscribe('/first', vi.fn(), {})
    const second = supervisor.subscribe('/second', vi.fn(), {})
    const [firstId, secondId] = child.sent.map(({ id }) => id)
    child.sendFrame({ op: 'subscribed', id: firstId })
    child.sendFrame({ op: 'subscribed', id: secondId })
    const firstClose = (await first).unsubscribe()
    expect(child.sent.at(-1)).toEqual({ op: 'unsubscribe', id: firstId })
    child.sendFrame({ op: 'unsubscribed', id: firstId })
    await firstClose
    await (await second).unsubscribe()

    const third = supervisor.subscribe('/third', vi.fn(), {})
    nextChild.sendFrame({ op: 'subscribed', id: nextChild.sent[0].id })
    await third
    expect(forkMock).not.toHaveBeenCalled()
  })

  it('waits for the packaged executable probe and falls back when the helper is absent', async () => {
    vi.stubGlobal(
      'process',
      Object.create(process, { resourcesPath: { value: '/bundle/Resources' } })
    )
    vi.stubEnv('QUIRKY_SIDECAR_BIN', undefined)
    vi.stubEnv('NODE_ENV', 'production')
    accessMock.mockRejectedValueOnce(new Error('missing'))
    const fallback = new FakeWatcherChild()
    forkMock.mockReturnValueOnce(fallback)

    const pending = supervisor.subscribe('/root', vi.fn(), {})
    await vi.waitFor(() =>
      expect(fallback.sent[0]).toMatchObject({ op: 'subscribe', dir: '/root' })
    )
    acknowledgeWatcherSubscribe(fallback)
    await pending
    expect(accessMock).toHaveBeenCalledWith(
      '/bundle/Resources/bin/quirky-sidecar',
      expect.any(Number)
    )
    expect(spawnMock).not.toHaveBeenCalled()
  })
})
