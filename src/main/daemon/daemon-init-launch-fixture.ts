import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, vi, type Mock } from 'vitest'
import type { DaemonLaunchPolicy } from './daemon-out-of-process-launcher'
import type { DaemonLauncher } from './daemon-spawner'
import {
  FAKE_DAEMON_ENTRY_PATH,
  FAKE_RUNTIME_DIR,
  FAKE_USER_DATA_PATH
} from './daemon-init-test-harness'

const mocks = await vi.hoisted(async () =>
  (await import('./daemon-init-test-harness')).createDaemonInitMocks()
)

vi.mock('fs', () => mocks.moduleFactories.fs())
vi.mock('child_process', async (importOriginal) =>
  mocks.moduleFactories.childProcess(await importOriginal<Record<string, unknown>>())
)
vi.mock('net', () => mocks.moduleFactories.net())
vi.mock('./daemon-health', () => mocks.moduleFactories.daemonHealth())
vi.mock('./daemon-pid-identity', () => mocks.moduleFactories.daemonPidIdentity())
vi.mock('./daemon-tcc-attribution', () => mocks.moduleFactories.daemonTccAttribution())
vi.mock('./daemon-bundle-staleness', () => mocks.moduleFactories.daemonBundleStaleness())
vi.mock('./daemon-stale-kill', () => mocks.moduleFactories.daemonStaleKill())
vi.mock('./daemon-process-start-time', () => mocks.moduleFactories.daemonProcessStartTime())
vi.mock('./daemon-pid-file-parse', () => mocks.moduleFactories.daemonPidFileParse())
vi.mock('./client', () => mocks.moduleFactories.client())
vi.mock('./daemon-spawner', () => mocks.moduleFactories.daemonSpawner())
vi.mock('./daemon-pty-adapter', () => mocks.moduleFactories.daemonPtyAdapter())
vi.mock('../ipc/pty/provider/registry', () => mocks.moduleFactories.ptyProviderRegistry())
vi.mock('../ipc/pty/provider/listener-lifecycle', () =>
  mocks.moduleFactories.ptyListenerLifecycle()
)

/** The daemon-init mock graph; importing this module also registers the module mocks. */
export const daemonInit = mocks

type DaemonInitModule = Awaited<ReturnType<typeof mocks.importFresh>>

/** Installs the dead-socket default and undoes every spy and fake clock after each test. */
export function useDaemonInitLifecycle(): void {
  beforeEach(() => {
    mocks.installDefaultNetConnectStub()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })
}

function isDaemonLauncher(value: unknown): value is DaemonLauncher {
  return typeof value === 'function'
}

/** Initializes a fresh daemon-init and returns the launcher it handed its spawner. */
export async function startDaemonLauncher(policy?: DaemonLaunchPolicy) {
  const mod = await mocks.importFresh()
  await mod.initDaemonPtyProvider(undefined, policy)
  const launcher = mocks.spawnerInstances.at(-1)?.launcher
  if (!isDaemonLauncher(launcher)) {
    throw new Error('initDaemonPtyProvider did not construct a spawner')
  }
  const launch = (pidPath?: string, launchNonce?: string) =>
    launcher('/fake/socket', '/fake/token', pidPath, launchNonce)
  return { mod, launch }
}

export const READY_MESSAGE = { type: 'ready', pid: 12345, startedAtMs: 1_000_000 }

type ChildScript = {
  message?: unknown
  error?: Error
  exitCode?: number
  pid?: number | null
  connected?: boolean
  stderrTail?: string
}

export type FakeChild = EventEmitter & {
  pid: number | undefined
  connected: boolean
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  stderr: EventEmitter & { destroy: Mock }
  kill: Mock
  disconnect: Mock
  unref: Mock
  exit: (code: number) => void
}

/** A forked daemon child that plays its script as soon as the launcher subscribes to it. */
export function fakeDaemonChild(script: ChildScript = { message: READY_MESSAGE }): FakeChild {
  const stderr = Object.assign(new EventEmitter(), { destroy: vi.fn() })
  const child: FakeChild = Object.assign(new EventEmitter(), {
    pid: script.pid === null ? undefined : (script.pid ?? 12345),
    connected: script.connected ?? false,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    stderr,
    kill: vi.fn(() => true),
    disconnect: vi.fn(() => {
      child.connected = false
    }),
    unref: vi.fn(),
    exit(code: number): void {
      child.exitCode = code
      child.emit('exit', code)
    }
  })
  vi.spyOn(child, 'off')
  vi.spyOn(stderr, 'off')
  const played = new Set<string | symbol>()
  child.on('newListener', (event) => {
    if (played.has(event)) {
      return
    }
    played.add(event)
    if (event === 'message' && script.message !== undefined) {
      queueMicrotask(() => child.emit('message', script.message))
    } else if (event === 'error' && script.error) {
      queueMicrotask(() => child.emit('error', script.error))
    } else if (event === 'exit' && script.exitCode !== undefined) {
      const code = script.exitCode
      queueMicrotask(() => {
        if (script.stderrTail !== undefined) {
          stderr.emit('data', Buffer.from(script.stderrTail))
        }
        child.exit(code)
      })
    }
  })
  return child
}

export function forkNextDaemonChild(script?: ChildScript): FakeChild {
  const child = fakeDaemonChild(script)
  mocks.forkMock.mockReturnValueOnce(child)
  return child
}

type FakeDaemonClient = {
  ensureConnected: Mock
  ensureConnectedWithin: Mock
  request: Mock
  disconnect: Mock
  getDaemonIdentity?: Mock
}

export function fakeDaemonClient(overrides: Partial<FakeDaemonClient> = {}): FakeDaemonClient {
  return {
    ensureConnected: vi.fn(async () => {}),
    ensureConnectedWithin: vi.fn(async () => {}),
    request: vi.fn(async () => ({ sessions: [] })),
    disconnect: vi.fn(),
    ...overrides
  }
}

export function unconnectableDaemonClient(reason: string): FakeDaemonClient {
  const refuse = async (): Promise<void> => {
    throw new Error(reason)
  }
  return fakeDaemonClient({
    ensureConnected: vi.fn(refuse),
    ensureConnectedWithin: vi.fn(refuse)
  })
}

export function queueDaemonClient(client: object): void {
  mocks.daemonClientMock.mockImplementationOnce(function QueuedDaemonClient() {
    return client
  })
}

/** A client whose session listing answers with `inventory`, or fails when it is an Error. */
export function inventoryClient(inventory: object): FakeDaemonClient {
  return fakeDaemonClient({
    request: vi.fn(async (method: string) => {
      if (method !== 'listSessions') {
        return {}
      }
      if (inventory instanceof Error) {
        throw inventory
      }
      return inventory
    })
  })
}

export function liveSessions(count: number) {
  return {
    sessions: Array.from({ length: count }, (_, index) => ({
      sessionId: `s${index}`,
      isAlive: true
    }))
  }
}

export function queueSpawnerResult(
  name: string,
  extra: {
    mode?: 'degraded-new-pty-fallback'
    quarantine?: 'host-image-severed'
  } = {}
): void {
  mocks.ensureRunningOverrides.push(async () => ({
    socketPath: `/fake/${name}-socket`,
    tokenPath: `/fake/${name}-token`,
    ...extra
  }))
}

export async function expectDegradedProvider(mod: DaemonInitModule) {
  const { DegradedDaemonPtyProvider } = await import('./degraded-daemon-pty-provider')
  const provider = mod.getDaemonProvider()
  expect(provider).toBeInstanceOf(DegradedDaemonPtyProvider)
  if (!(provider instanceof DegradedDaemonPtyProvider)) {
    throw new Error('expected degraded routing')
  }
  return provider
}

export function expectDaemonKept(): void {
  expect(mocks.killStaleDaemonMock).not.toHaveBeenCalled()
  expect(mocks.forkMock).not.toHaveBeenCalled()
}

/** The stale daemon was killed by identity and exactly one detached replacement was forked. */
export function expectDaemonReplaced(...extraArgs: string[]): void {
  expect(mocks.killStaleDaemonMock).toHaveBeenCalledWith(
    FAKE_RUNTIME_DIR,
    '/fake/socket',
    '/fake/token'
  )
  expect(mocks.forkMock).toHaveBeenCalledOnce()
  expect(mocks.forkMock).toHaveBeenCalledWith(
    FAKE_DAEMON_ENTRY_PATH,
    expect.arrayContaining([
      '--socket',
      '/fake/socket',
      '--token',
      '/fake/token',
      ...extraArgs,
      '--log-file',
      join(FAKE_USER_DATA_PATH, 'logs', 'daemon.log')
    ]),
    expect.objectContaining({ cwd: '/fake/userData', detached: true })
  )
}
