import { EventEmitter } from 'node:events'
import type * as NodeFs from 'node:fs'
import type * as BunExecutable from '../../shared/bun-compiled-executable'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acknowledgeWatcherSubscribe, FakeWatcherChild } from './parcel-watcher-process-test-child'
import type { HostToWatcherMessage } from './parcel-watcher-process-protocol'
import type { RustWatcherPing } from './rust-watcher-protocol'

const { spawnMock, forkMock, accessMock, hasAppEnvironment, isPackaged, isBunCompiledExecutable } =
  vi.hoisted(() => ({
    spawnMock: vi.fn(),
    forkMock: vi.fn(),
    accessMock: vi.fn(),
    hasAppEnvironment: vi.fn(() => true),
    isPackaged: vi.fn(() => false),
    isBunCompiledExecutable: vi.fn(() => false)
  }))
vi.mock('@quirky/process-host', () => ({ spawnProcess: spawnMock }))
vi.mock('node:child_process', () => ({ fork: forkMock }))
vi.mock('node:fs/promises', () => ({ access: accessMock }))
vi.mock('../../shared/bun-compiled-executable', async (importOriginal) => ({
  ...(await importOriginal<typeof BunExecutable>()),
  isBunCompiledExecutable
}))
vi.mock('../../shared/app-environment', () => ({
  hasAppEnvironment,
  getAppEnvironment: () => ({ isPackaged, getAppPath: () => '/standalone' })
}))
vi.mock('../quirkyd/quirkyd-app-paths', () => ({
  resolveQuirkydInstallRoot: () => '/standalone'
}))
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
  sent: (HostToWatcherMessage | RustWatcherPing)[] = []
  kill = vi.fn(() => {
    this.exit(null, 'SIGTERM')
    this.close()
    return true
  })

  constructor() {
    super()
    this.stdin.setEncoding('utf8').on('data', (frame: string) => {
      // SAFETY: each test write is a single NDJSON command from sendToWatcherChild.
      this.sent.push(JSON.parse(frame) as HostToWatcherMessage | RustWatcherPing)
    })
  }

  sendFrame(frame: object): void {
    this.stdout.write(`${JSON.stringify(frame)}\n`)
  }

  hello(version = 1): void {
    this.sendFrame({ op: 'hello', version })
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
  vi.stubGlobal(
    'process',
    Object.create(process, { platform: { value: 'darwin' }, arch: { value: 'arm64' } })
  )
  hasAppEnvironment.mockReturnValue(true)
  isPackaged.mockReturnValue(false)
  isBunCompiledExecutable.mockReturnValue(false)
  vi.stubEnv('QUIRKY_SIDECAR_BIN', '/bundle/quirky-sidecar')
  vi.stubEnv('QUIRKY_USE_RUST_WATCHER', undefined)
  supervisor = new WatcherProcessSupervisor({ useInProcessVitestFallback: false })
  spawnMock.mockImplementation(() => new Sidecar())
})

afterEach(() => {
  supervisor.resetForTest()
  vi.useRealTimers()
  vi.restoreAllMocks()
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
    expect(first.sent).toEqual([])
    first.sendFrame({ op: 'subscribed', id: 1 })
    expect(first.sent).toEqual([])
    first.hello()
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
    replacement.hello()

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

  it('retries an isolated crash on Rust and falls back after the second crash', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const child = new Sidecar()
    const retry = new Sidecar()
    const fallback = new FakeWatcherChild()
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(retry)
    forkMock.mockReturnValueOnce(fallback)
    const onInterruption = vi.fn()
    const pending = supervisor.subscribe('/root', vi.fn(), {}, { onInterruption })
    child.hello()
    child.exit(null, 'SIGSEGV')
    child.close()

    retry.hello()
    expect(retry.sent[0]).toMatchObject({ op: 'subscribe', dir: '/root' })
    expect(forkMock).not.toHaveBeenCalled()
    expect(warning).not.toHaveBeenCalled()
    retry.exit(null, 'SIGSEGV')
    retry.close()
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('using Parcel for this session')
    )

    acknowledgeWatcherSubscribe(fallback)
    await pending
    expect(onInterruption).toHaveBeenCalledOnce()
  })

  it('keeps replaying onto bundled Rust after crashes in the standalone runtime', async () => {
    isBunCompiledExecutable.mockReturnValue(true)
    hasAppEnvironment.mockReturnValue(false)
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('QUIRKY_USE_RUST_WATCHER', '0')
    accessMock.mockResolvedValue(undefined)
    const first = new Sidecar()
    const second = new Sidecar()
    const third = new Sidecar()
    spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second).mockReturnValueOnce(third)
    const onChange = vi.fn()
    const pending = supervisor.subscribe('/root', onChange, {})
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(1))
    for (const child of [first, second]) {
      child.hello()
      child.exit(1)
      child.close()
    }
    third.hello()
    const id = third.sent[0].id
    third.sendFrame({ op: 'subscribed', id })
    await pending
    const events = [{ type: 'update', path: '/root/after.txt' }]
    third.sendFrame({ op: 'events', id, events })
    expect(onChange).toHaveBeenCalledWith(null, events)
    expect(spawnMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        program: '/standalone/bin/quirky-sidecar',
        args: ['watch']
      })
    )
    expect(forkMock).not.toHaveBeenCalled()
  })

  it('does not latch Parcel after a transient spawn error', async () => {
    const fallback = new FakeWatcherChild()
    const retry = new Sidecar()
    spawnMock
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('too many open files'), { code: 'EMFILE' })
      })
      .mockReturnValueOnce(retry)
    forkMock.mockReturnValueOnce(fallback)
    const first = supervisor.subscribe('/root', vi.fn(), {})
    acknowledgeWatcherSubscribe(fallback)
    const closing = (await first).unsubscribe()
    fallback.emit('exit', 0, null)
    await closing

    const next = supervisor.subscribe('/root', vi.fn(), {})
    retry.hello()
    retry.sendFrame({ op: 'subscribed', id: retry.sent[0].id })
    await next
  })

  it.each(['ENOENT', 'EACCES', 'ENOEXEC'])(
    'falls back after a permanent %s launch error',
    async (code) => {
      const child = Object.assign(new EventEmitter(), {
        stdin: null,
        stdout: null,
        stderr: null,
        exitCode: null,
        signalCode: null,
        kill: vi.fn(() => false)
      })
      const fallback = new FakeWatcherChild()
      spawnMock.mockReturnValueOnce(child)
      forkMock.mockReturnValueOnce(fallback)
      const pending = supervisor.subscribe('/root', vi.fn(), {})

      child.emit('error', Object.assign(new Error('sidecar could not start'), { code }))
      child.emit('close', -2, null)
      await vi.waitFor(() =>
        expect(fallback.sent[0]).toMatchObject({ op: 'subscribe', dir: '/root' })
      )
      acknowledgeWatcherSubscribe(fallback)
      await pending
    }
  )

  it.each(['missing hello', 'wrong version', 'command backlog'] as const)(
    'falls back with the subscription intact after %s',
    async (failure) => {
      vi.useFakeTimers()
      const child = new Sidecar()
      const fallback = new FakeWatcherChild()
      spawnMock.mockReturnValueOnce(child)
      forkMock.mockReturnValueOnce(fallback)
      const pending = supervisor.subscribe(
        '/root',
        vi.fn(),
        failure === 'command backlog' ? { ignore: ['x'.repeat(257 * 1024)] } : {}
      )
      if (failure === 'wrong version') {
        child.hello(2)
      }
      await vi.advanceTimersByTimeAsync(failure === 'missing hello' ? 3_000 : 0)

      expect(child.kill).toHaveBeenCalledOnce()
      expect(child.sent).toEqual([])
      acknowledgeWatcherSubscribe(fallback)
      await pending
    }
  )

  it('keeps a responsive sidecar, then falls back when a later heartbeat is not answered', async () => {
    vi.useFakeTimers()
    const child = new Sidecar()
    const fallback = new FakeWatcherChild()
    spawnMock.mockReturnValueOnce(child)
    forkMock.mockReturnValueOnce(fallback)
    const onInterruption = vi.fn()
    const pending = supervisor.subscribe('/root', vi.fn(), {}, { onInterruption })
    child.hello()
    const { id } = child.sent[0]
    child.sendFrame({ op: 'subscribed', id })
    await pending

    await vi.advanceTimersByTimeAsync(15_000)
    const ping = child.sent.at(-1)
    expect(ping).toMatchObject({ op: 'ping' })
    child.sendFrame({ op: 'pong', id: ping?.id })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(child.sent.at(-1)).not.toEqual(ping)
    expect(child.kill).not.toHaveBeenCalled()
    child.sendFrame({ op: 'pong', id: ping?.id })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(child.kill).toHaveBeenCalledOnce()
    acknowledgeWatcherSubscribe(fallback)
    expect(onInterruption).toHaveBeenCalledOnce()
  })

  it('replays after exit even if the sidecar pipes never close', async () => {
    vi.useFakeTimers()
    const child = new Sidecar()
    const replacement = new Sidecar()
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(replacement)
    const pending = supervisor.subscribe('/root', vi.fn(), {})
    child.hello()
    child.exit(2)

    await vi.advanceTimersByTimeAsync(1_999)
    expect(spawnMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    replacement.hello()
    replacement.sendFrame({ op: 'subscribed', id: replacement.sent[0].id })
    await pending
  })

  it('ignores invalid frames without delivering garbage or retiring a live watch', async () => {
    const child = new Sidecar()
    spawnMock.mockReturnValueOnce(child)
    const callback = vi.fn()
    const pending = supervisor.subscribe('/root', callback, {})
    child.hello()
    const { id } = child.sent[0]
    child.sendFrame({ op: 'subscribed', id })
    await pending

    child.sendFrame({ op: 'watch-error', id })
    child.sendFrame({ op: 'surprise', id, message: 'not a valid error' })
    child.sendFrame({ op: 'events', id, events: [{ type: 'create' }] })
    expect(callback).not.toHaveBeenCalled()
    const events = [{ type: 'create', path: '/root/real' }]
    child.sendFrame({ op: 'events', id, events })
    expect(callback).toHaveBeenCalledExactlyOnceWith(null, events)
  })

  it('sends unsubscribe over stdin and reuses Rust after host-requested teardown', async () => {
    const child = new Sidecar()
    const nextChild = new Sidecar()
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(nextChild)
    const first = supervisor.subscribe('/first', vi.fn(), {})
    const second = supervisor.subscribe('/second', vi.fn(), {})
    child.hello()
    const [firstId, secondId] = child.sent.map(({ id }) => id)
    child.sendFrame({ op: 'subscribed', id: firstId })
    child.sendFrame({ op: 'subscribed', id: secondId })
    const firstClose = (await first).unsubscribe()
    expect(child.sent.at(-1)).toEqual({ op: 'unsubscribe', id: firstId })
    child.sendFrame({ op: 'unsubscribed', id: firstId })
    await firstClose
    await (await second).unsubscribe()

    const third = supervisor.subscribe('/third', vi.fn(), {})
    nextChild.hello()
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

  it.each([
    { resourcesPath: '/bundle/Resources', expected: '/bundle/Resources/bin/quirky-sidecar' },
    { resourcesPath: undefined, expected: '/standalone/bin/quirky-sidecar' }
  ])(
    'ignores the dev override in a packaged install ($expected)',
    async ({ resourcesPath, expected }) => {
      vi.stubGlobal('process', Object.create(process, { resourcesPath: { value: resourcesPath } }))
      vi.stubEnv('NODE_ENV', 'production')
      isPackaged.mockReturnValue(true)
      accessMock.mockResolvedValueOnce(undefined)
      const child = new Sidecar()
      spawnMock.mockReturnValueOnce(child)

      const pending = supervisor.subscribe('/root', vi.fn(), {})
      await vi.waitFor(() =>
        expect(spawnMock).toHaveBeenCalledWith(expect.objectContaining({ program: expected }))
      )
      child.hello()
      child.sendFrame({ op: 'subscribed', id: child.sent[0].id })
      await pending
    }
  )
})
