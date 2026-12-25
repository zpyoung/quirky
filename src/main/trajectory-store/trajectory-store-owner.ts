import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { lock } from 'proper-lockfile'
import { createMemoryTrajectory, type TrajectoryStore } from '../../packages/plugin-sdk/trajectory'
import type { TrajectoryStoreConfiguration } from '../../shared/rpc-contract/trajectory-store-params'
import type {
  TrajectoryStoreCapability,
  TrajectoryStoreReason,
  TrajectoryStoreStatus
} from '../../shared/trajectory-store-status'
import {
  createTrajectdbClient,
  TrajectoryStoreError,
  type TrajectdbClient
} from './trajectdb-client'
import {
  identifyInstance,
  proveCapabilities,
  requireAuthentication,
  requireSupportedVersion
} from './trajectdb-instance-probe'
import {
  readProgramVersion,
  startTrajectdbServer,
  type TrajectdbServer
} from './trajectdb-server-process'
import { openTrajectdbStore, TRAJECTDB_MAX_EVENTS } from './trajectdb-trajectory-store'
import {
  ensureApiKey,
  readTrajectoryStoreSettings,
  saveTrajectoryStoreSettings
} from './trajectory-store-settings'

type TrajectdbConfiguration = Extract<TrajectoryStoreConfiguration, { engine: 'trajectdb' }>

// Replaying a write log can hold readiness back on a large data folder.
const START_TIMEOUT_MS = 30_000
const START_POLL_MS = 100
const RETRY_AFTER_MS = 30_000
const LEASE_STALE_MS = 10_000

const INCOMPATIBLE: readonly TrajectoryStoreReason[] = ['version_unsupported', 'authentication_off']
const STORE_CAPABILITIES: readonly TrajectoryStoreCapability[] = [
  'otlp-ingest',
  'scoped-read',
  'scoped-purge'
]

const OFF: TrajectoryStoreStatus = {
  state: 'disabled',
  reason: null,
  engine: null,
  version: null,
  capabilities: []
}

export type TrajectoryStoreOwner = {
  /** Never waits for the store. The first call after a start begins to connect. */
  status(): Promise<TrajectoryStoreStatus>
  /** Probes again and waits for the result. Callers at the same moment share one probe. */
  check(): Promise<TrajectoryStoreStatus>
  configure(configuration: TrajectoryStoreConfiguration): Promise<TrajectoryStoreStatus>
  /** Null unless a connected store proved it can write, read and purge. Never waits. */
  store(): TrajectoryStore | null
  close(): Promise<void>
}

/** The one owner of this host's optional trajectory store. Settings and data sit in `folder`. */
export function createTrajectoryStoreOwner(folder: string): TrajectoryStoreOwner {
  let status = OFF
  let configuration: TrajectoryStoreConfiguration | null = null
  let store: TrajectoryStore | null = null
  let server: TrajectdbServer | null = null
  let releaseLease: (() => Promise<void>) | null = null
  let attempt: { done: Promise<void>; abort: AbortController } | null = null
  let retryAt = 0
  let released: Promise<void> = Promise.resolve()
  let changes: Promise<unknown> = Promise.resolve()

  async function readConfiguration(): Promise<TrajectoryStoreConfiguration> {
    const saved = await readTrajectoryStoreSettings(folder)
    configuration ??= saved
    return configuration
  }

  function fail(reason: TrajectoryStoreReason): void {
    store = null
    status = {
      ...status,
      state: INCOMPATIBLE.includes(reason) ? 'incompatible' : 'unavailable',
      reason,
      capabilities: []
    }
  }

  function release(): Promise<void> {
    store = null
    const stopping = server
    const releasing = releaseLease
    server = null
    releaseLease = null
    released = released.then(async () => {
      await stopping?.stop().catch(() => {
        console.warn('[trajectory-store] TrajectDB was not seen to stop.')
      })
      // Last, so no other Quirky process starts a server while this one still stops.
      await releasing?.().catch(() => {})
    })
    return released
  }

  async function takeLease(dataFolder: string): Promise<void> {
    if (releaseLease) {
      return
    }
    try {
      releaseLease = await lock(dataFolder, {
        realpath: false,
        lockfilePath: join(dataFolder, 'quirky-owner.lock'),
        stale: LEASE_STALE_MS,
        onCompromised: () => {
          releaseLease = null
          attempt?.abort.abort()
          fail('owned_elsewhere')
          void release()
        }
      })
    } catch (error) {
      throw error instanceof Error && 'code' in error && error.code === 'ELOCKED'
        ? new TrajectoryStoreError('owned_elsewhere', 'Another Quirky process owns this store.')
        : error
    }
  }

  async function launch(
    { program, port }: TrajectdbConfiguration,
    dataFolder: string,
    client: TrajectdbClient,
    signal: AbortSignal
  ): Promise<{ version: string }> {
    if (!program) {
      throw new TrajectoryStoreError('not_running', 'No TrajectDB runs on the port.')
    }
    const version = await readProgramVersion(program)
    status = { ...status, version }
    requireSupportedVersion(version)
    signal.throwIfAborted()
    const started = startTrajectdbServer({ program, port, dataFolder })
    server = started
    started.onExit(() => {
      // While an attempt runs, the attempt reports why the server is gone.
      if (server === started && !attempt) {
        fail('server_stopped')
        void release()
      }
    })
    const deadline = Date.now() + START_TIMEOUT_MS
    while (Date.now() < deadline) {
      signal.throwIfAborted()
      const instance = await identifyInstance(client)
      if (started.exited) {
        // Another program can have taken the port between the probe and the launch.
        throw new TrajectoryStoreError(
          instance === 'absent' ? 'start_failed' : 'port_conflict',
          'TrajectDB exited while it started.'
        )
      }
      if (typeof instance === 'object') {
        return instance
      }
      await delay(START_POLL_MS, undefined, { signal })
    }
    throw new TrajectoryStoreError('start_failed', 'TrajectDB did not become ready in time.')
  }

  /** Failures after a connection show as degraded until a call works again. */
  function watched(connected: TrajectoryStore): TrajectoryStore {
    const watch = async <T>(call: Promise<T>): Promise<T> => {
      try {
        const result = await call
        if (
          store === observed &&
          status.state === 'degraded' &&
          status.reason !== 'capability_failed'
        ) {
          status = { ...status, state: 'ready', reason: null }
        }
        return result
      } catch (error) {
        if (store === observed && error instanceof TrajectoryStoreError) {
          status = { ...status, state: 'degraded', reason: error.reason }
        }
        throw error
      }
    }
    const observed: TrajectoryStore = {
      capabilities: connected.capabilities,
      accept: (batch) => watch(connected.accept(batch)),
      coverage: () => watch(connected.coverage()),
      history: { read: (query) => watch(connected.history.read(query)) },
      purge: (scope) => watch(connected.purge(scope))
    }
    return observed
  }

  async function connectTrajectdb(
    configured: TrajectdbConfiguration,
    wasReady: boolean,
    signal: AbortSignal
  ): Promise<void> {
    await released
    const dataFolder = configured.dataFolder ?? join(folder, 'trajectdb')
    await mkdir(dataFolder, { recursive: true, mode: 0o700 })
    await takeLease(dataFolder)
    const client = createTrajectdbClient(configured.port, await ensureApiKey(dataFolder))
    const deadline = Date.now() + START_TIMEOUT_MS
    let instance = await identifyInstance(client)
    while (instance === 'starting' && Date.now() < deadline) {
      await delay(START_POLL_MS, undefined, { signal })
      instance = await identifyInstance(client)
    }
    if (instance === 'starting') {
      throw new TrajectoryStoreError('start_failed', 'TrajectDB did not become ready in time.')
    }
    if (instance === 'absent') {
      instance = await launch(configured, dataFolder, client, signal)
    }
    status = { ...status, version: instance.version }
    requireSupportedVersion(instance.version)
    await requireAuthentication(client)
    signal.throwIfAborted()
    const capabilities = await proveCapabilities(client)
    const usable = STORE_CAPABILITIES.every((capability) => capabilities.includes(capability))
    const complete = usable && capabilities.includes('trajectory-predicate')
    // A store that still works is kept, so checking it doesn't reset its readers' cursors.
    const kept = wasReady ? store : null
    const opened = usable ? (kept ?? watched(await openTrajectdbStore(client))) : null
    signal.throwIfAborted()
    if (server?.exited) {
      throw new TrajectoryStoreError('server_stopped', 'TrajectDB stopped.')
    }
    store = opened
    status = {
      ...status,
      state: complete ? 'ready' : 'degraded',
      reason: complete ? null : 'capability_failed',
      capabilities
    }
  }

  async function connect(signal: AbortSignal): Promise<void> {
    const configured = configuration ?? (await readConfiguration())
    if (configured.engine === 'none') {
      status = OFF
      return
    }
    if (configured.engine === 'memory') {
      store ??= createMemoryTrajectory({ maxEvents: TRAJECTDB_MAX_EVENTS })
      status = {
        ...OFF,
        state: 'ready',
        engine: 'memory',
        capabilities: ['scoped-read', 'scoped-purge']
      }
      return
    }
    const wasReady = status.state === 'ready'
    status = { ...OFF, state: 'connecting', engine: 'trajectdb' }
    try {
      await connectTrajectdb(configured, wasReady, signal)
    } catch (error) {
      if (!signal.aborted) {
        fail(error instanceof TrajectoryStoreError ? error.reason : 'start_failed')
      }
      await release()
    }
  }

  function begin(): Promise<void> {
    if (!attempt) {
      const abort = new AbortController()
      const done = connect(abort.signal).finally(() => {
        attempt = null
        retryAt = Date.now() + RETRY_AFTER_MS
      })
      attempt = { done, abort }
    }
    return attempt.done
  }

  async function stopAttempt(): Promise<void> {
    attempt?.abort.abort()
    await attempt?.done
    await release()
  }

  /** Also how a store that stopped comes back, at most once in a while. */
  function wake(): void {
    if (configuration && configuration.engine !== 'none' && !attempt && Date.now() >= retryAt) {
      if (status.state === 'disabled' || status.state === 'unavailable') {
        void begin()
      }
    }
  }

  return {
    async status() {
      await readConfiguration()
      wake()
      return status
    },
    async check() {
      await begin()
      return status
    },
    configure(next) {
      const run = changes.then(async () => {
        await saveTrajectoryStoreSettings(folder, next)
        configuration = next
        await stopAttempt()
        status = OFF
        void begin()
        return status
      })
      changes = run.catch(() => {})
      return run
    },
    store() {
      wake()
      return store
    },
    close: stopAttempt
  }
}
