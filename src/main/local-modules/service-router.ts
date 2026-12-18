import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { z } from 'zod'
import type {
  LocalModuleBuild,
  LocalModuleCompiledEntry
} from '../../shared/local-modules/artifacts'
import type { LocalModuleServiceDescriptor } from '../../shared/local-modules/services'
import { nextPluginWorkerGeneration } from '../plugins/plugin-worker-generation-retention'
import { pluginWorkerErrorText } from '../plugins/plugin-worker-lifecycle'
import { PluginWorkerSlotPool } from '../plugins/plugin-worker-slot-pool'
import { currentWorkerEntryLayout, resolveWorkerThreadEntryPath } from '../worker-thread-entry-path'
import type { LocalModuleWorkerData, LocalModuleWorkerRequest } from './worker-entry'

const WORKER_ENTRY = 'local-module-worker-entry.js'
const STARTUP_TIMEOUT_MS = 5_000
const REQUEST_TIMEOUT_MS = 60_000
const DRAIN_TIMEOUT_MS = 10_000
const MAX_GENERATIONS_PER_SERVICE = 2
const MAX_PENDING_REQUESTS = 64

export class LocalModuleWorkerError extends Error {
  constructor(
    readonly moduleId: string,
    message: string
  ) {
    super(`${moduleId}: ${message}`)
    this.name = 'LocalModuleWorkerError'
  }
}

/**
 * An installed, main-process-owned service: the schemas bound every payload crossing
 * the worker boundary and `installed` is the fallback whenever no worker is active.
 */
export type ServiceDefinition<Input, Output> = {
  readonly descriptor: LocalModuleServiceDescriptor
  readonly input: z.ZodType<Input>
  readonly output: z.ZodType<Output>
  /** Names the result in worker failure messages. */
  readonly outputLabel: string
  readonly installed: (input: Input) => Output | Promise<Output>
}

type RegisteredService = {
  readonly descriptor: LocalModuleServiceDescriptor
  readonly outputLabel: string
  readonly output: { safeParse(value: unknown): { success: boolean; data?: unknown } }
}
const ROUTER_ID = 'local-module'

function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return value instanceof Promise
}

type ServiceFailureHandler = (error: LocalModuleWorkerError, hash: string) => void
type StagedServices = { commit(): void; discard(): void }
type StagePlan = {
  service: RegisteredService
  next: ServiceGeneration | undefined
  previous: ServiceGeneration | undefined
}
type Stage = { controller: AbortController; candidates: ServiceGeneration[] }

type PendingRequest = {
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  timer: NodeJS.Timeout
}

class ServiceGeneration {
  private readonly startup = Promise.withResolvers<void>()
  readonly ready = this.startup.promise
  private readonly pending = new Map<number, PendingRequest>()
  private startupTimer: NodeJS.Timeout | undefined
  private drainTimer: NodeJS.Timeout | undefined
  private sequence = 0
  private stopped: LocalModuleWorkerError | undefined

  constructor(
    private readonly service: RegisteredService,
    readonly hash: string,
    private readonly generation: number,
    private readonly worker: Worker,
    private readonly onFailure: (worker: ServiceGeneration, error: LocalModuleWorkerError) => void,
    startupTimeoutMs: number
  ) {
    this.startupTimer = setTimeout(
      () => this.fail('did not become ready'),
      startupTimeoutMs
    ).unref()
    worker.on('message', (message: unknown) => this.receive(message))
    worker.on('messageerror', () => this.fail('sent an unreadable response'))
    worker.on('error', (error) => this.fail(pluginWorkerErrorText(error)))
    worker.on('exit', (code) => this.fail(`exited (${code})`))
    worker.unref()
  }

  get failure(): LocalModuleWorkerError | undefined {
    return this.stopped
  }

  private get moduleId(): string {
    return this.service.descriptor.moduleId
  }

  /** Sends validated input; the request stays on this generation until it settles. */
  run(input: unknown): Promise<unknown> {
    if (this.stopped) {
      return Promise.reject(this.stopped)
    }
    if (this.pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(
        new LocalModuleWorkerError(
          this.moduleId,
          `too many pending ${this.service.descriptor.id} requests`
        )
      )
    }
    const id = ++this.sequence
    const { promise, resolve, reject } = Promise.withResolvers<unknown>()
    const timer = setTimeout(() => this.fail(`request ${id} timed out`), REQUEST_TIMEOUT_MS).unref()
    this.pending.set(id, { resolve, reject, timer })
    const request: LocalModuleWorkerRequest = { id, input }
    try {
      this.worker.postMessage(request)
    } catch (error) {
      this.fail(pluginWorkerErrorText(error))
    }
    return promise
  }

  retire(timeoutMs: number): void {
    if (!this.stopped) {
      if (this.pending.size === 0) {
        this.close('retired')
      } else {
        this.drainTimer = setTimeout(
          () => this.close('exceeded its drain deadline'),
          timeoutMs
        ).unref()
      }
    }
  }

  close(reason: string): LocalModuleWorkerError | undefined {
    if (this.stopped) {
      return undefined
    }
    const error = new LocalModuleWorkerError(
      this.moduleId,
      `generation ${this.generation} ${reason}`
    )
    this.stopped = error
    clearTimeout(this.startupTimer)
    clearTimeout(this.drainTimer)
    this.startup.reject(error)
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.reject(error)
    }
    this.pending.clear()
    void this.worker.terminate().catch(() => undefined)
    return error
  }

  private take(id: number): PendingRequest | undefined {
    const request = this.pending.get(id)
    if (request) {
      this.pending.delete(id)
      clearTimeout(request.timer)
      if (this.drainTimer && this.pending.size === 0) {
        this.close('retired')
      }
    }
    return request
  }

  private fail(reason: string): void {
    const error = this.close(reason)
    if (error) {
      this.onFailure(this, error)
    }
  }

  private receive(message: unknown): void {
    if (this.stopped) {
      return
    }
    if (message && typeof message === 'object' && 'type' in message) {
      if (message.type === 'ready' && this.startupTimer) {
        clearTimeout(this.startupTimer)
        this.startupTimer = undefined
        this.startup.resolve()
        return
      }
      if (message.type === 'failed' && 'error' in message && typeof message.error === 'string') {
        this.fail(message.error)
        return
      }
      if (message.type === 'result' && 'id' in message && typeof message.id === 'number') {
        if (!this.pending.has(message.id)) {
          return
        }
        const parsed = this.service.output.safeParse('value' in message ? message.value : undefined)
        if (parsed.success) {
          this.take(message.id)?.resolve(parsed.data)
          return
        }
        this.fail(`returned an invalid ${this.service.outputLabel}`)
        return
      }
    }
    this.fail('sent an incompatible worker response')
  }
}

function workerModuleFor(
  services: readonly RegisteredService[],
  modules: LocalModuleBuild['modules']
): Map<string, LocalModuleCompiledEntry> {
  const owned = new Set(services.map((service) => service.descriptor.moduleId))
  const selected = new Map<string, LocalModuleCompiledEntry>()
  for (const module of modules) {
    const isService = owned.has(module.id)
    if (module.kind !== 'worker' && !isService) {
      continue
    }
    if (
      !isService ||
      selected.has(module.id) ||
      module.kind !== 'worker' ||
      module.imports.length !== 0 ||
      module.exports.length !== 1 ||
      module.exports[0] !== 'run' ||
      module.style ||
      module.requires?.length
    ) {
      throw new LocalModuleWorkerError(
        module.id,
        'incompatible or undeclared local worker contract'
      )
    }
    if (createHash('sha256').update(module.body).digest('hex') !== module.hash) {
      throw new LocalModuleWorkerError(module.id, 'worker artifact hash mismatch')
    }
    selected.set(module.id, module)
  }
  return selected
}

/**
 * Routes each installed service to its active worker generation or to the installed
 * implementation. Only installed main-process callers hold a `ServiceDefinition`, so
 * there is no generic invoke for renderers or artifacts to reach.
 */
export function createServiceRouter({
  services,
  entryPath,
  drainTimeoutMs = DRAIN_TIMEOUT_MS,
  startupTimeoutMs = STARTUP_TIMEOUT_MS
}: {
  services: readonly RegisteredService[]
  entryPath?: string
  drainTimeoutMs?: number
  startupTimeoutMs?: number
}) {
  const generations = new Map<string, number>()
  const slots = new Map(
    services.map((service) => [
      service.descriptor.id,
      new PluginWorkerSlotPool(MAX_GENERATIONS_PER_SERVICE)
    ])
  )
  const active = new Map<string, ServiceGeneration>()
  let staging: Stage | undefined
  let onFailure: ServiceFailureHandler | undefined

  function reportFailure(worker: ServiceGeneration, error: LocalModuleWorkerError): void {
    const handler = onFailure
    if (handler) {
      queueMicrotask(() => {
        if (handler === onFailure) {
          handler(error, worker.hash)
        }
      })
    }
  }

  async function startCandidate(
    service: RegisteredService,
    module: LocalModuleCompiledEntry,
    stage: Stage,
    requireCurrentStage: () => void
  ): Promise<ServiceGeneration> {
    const { id, moduleId } = service.descriptor
    const directory = await mkdtemp(join(tmpdir(), 'quirky-local-module-'))
    try {
      const path = join(directory, 'module.cjs')
      await writeFile(path, module.body, { mode: 0o400, flag: 'wx' })
      requireCurrentStage()
      const slotSignal = AbortSignal.any([
        stage.controller.signal,
        AbortSignal.timeout(startupTimeoutMs)
      ])
      const pool = slots.get(id)
      if (!pool) {
        throw new LocalModuleWorkerError(moduleId, 'service is not registered')
      }
      const slot = await pool.acquire(slotSignal).catch(() => {
        requireCurrentStage()
        throw new LocalModuleWorkerError(
          moduleId,
          'timed out waiting for older generations to exit'
        )
      })
      let candidate: ServiceGeneration | undefined
      try {
        requireCurrentStage()
        const workerData: LocalModuleWorkerData = { path, hash: module.hash }
        const worker = new Worker(
          entryPath ??
            resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY),
          { workerData, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 } }
        )
        worker.once('exit', slot.release)
        candidate = new ServiceGeneration(
          service,
          module.hash,
          nextPluginWorkerGeneration(id, generations),
          worker,
          (failed, error) => {
            if (active.get(id) === failed) {
              active.delete(id)
              reportFailure(failed, error)
            }
          },
          startupTimeoutMs
        )
        stage.candidates.push(candidate)
        await candidate.ready
        return candidate
      } finally {
        if (!candidate) {
          slot.release()
        }
      }
    } finally {
      // The entry has loaded the private CJS file before it acknowledges readiness.
      await rm(directory, { recursive: true, force: true })
    }
  }

  /**
   * Starts a candidate for every service whose worker module changed. Nothing serves
   * until `commit`; `discard` closes the candidates and leaves active generations alone.
   */
  async function stage(modules: LocalModuleBuild['modules']): Promise<StagedServices> {
    const selected = workerModuleFor(services, modules)
    if (staging) {
      throw new LocalModuleWorkerError(ROUTER_ID, 'another worker revision is already staged')
    }
    const current: Stage = { controller: new AbortController(), candidates: [] }
    staging = current

    function requireCurrentStage(): void {
      if (staging !== current) {
        throw new LocalModuleWorkerError(ROUTER_ID, 'worker stage was superseded')
      }
    }

    try {
      const plans: StagePlan[] = []
      for (const service of services) {
        const module = selected.get(service.descriptor.moduleId)
        const previous = active.get(service.descriptor.id)
        const candidate =
          module && previous?.hash !== module.hash
            ? await startCandidate(service, module, current, requireCurrentStage)
            : undefined
        plans.push({ service, previous, next: module ? (candidate ?? previous) : undefined })
      }
      requireCurrentStage()
      for (const { next } of plans) {
        if (next?.failure) {
          throw next.failure
        }
      }
      return {
        commit() {
          if (staging !== current) {
            return
          }
          staging = undefined
          for (const { service, previous, next } of plans) {
            if (next?.failure) {
              if (next !== previous) {
                reportFailure(next, next.failure)
              }
              continue
            }
            const retired = active.get(service.descriptor.id)
            if (next) {
              active.set(service.descriptor.id, next)
            } else {
              active.delete(service.descriptor.id)
            }
            if (retired !== next) {
              retired?.retire(drainTimeoutMs)
            }
          }
        },
        discard() {
          if (staging === current) {
            staging = undefined
            for (const candidate of current.candidates) {
              candidate.close('stage was discarded')
            }
          }
        }
      }
    } catch (error) {
      if (staging === current) {
        staging = undefined
      }
      for (const candidate of current.candidates) {
        candidate.close('stage failed')
      }
      if (error instanceof LocalModuleWorkerError) {
        throw error
      }
      throw new LocalModuleWorkerError(ROUTER_ID, pluginWorkerErrorText(error))
    }
  }

  function reset(): void {
    const staged = staging
    const retired = [...active.values()]
    staging = undefined
    active.clear()
    staged?.controller.abort()
    for (const candidate of staged?.candidates ?? []) {
      candidate.close('stage was reset')
    }
    for (const generation of retired) {
      generation.retire(drainTimeoutMs)
    }
  }

  /**
   * Runs one request on the service's active generation, or on the installed
   * implementation when none is active. Input and worker output are schema-checked;
   * a request never moves to another generation once sent.
   */
  function route<Input, Output>(
    service: ServiceDefinition<Input, Output>,
    input: Input | Promise<Input>
  ): Output | Promise<Output> {
    const dispatch = (value: Input): Output | Promise<Output> => {
      const parsed = service.input.safeParse(value)
      if (!parsed.success) {
        return Promise.reject(
          new LocalModuleWorkerError(
            service.descriptor.moduleId,
            `invalid ${service.descriptor.id} request`
          )
        )
      }
      const generation = active.get(service.descriptor.id)
      if (!generation) {
        return service.installed(parsed.data)
      }
      return generation.run(parsed.data).then((result) => service.output.parse(result))
    }
    return isPromise(input) ? input.then(dispatch) : dispatch(input)
  }

  function setFailureHandler(handler: ServiceFailureHandler | undefined): void {
    onFailure = handler
  }

  /** True while a worker generation (not the installed implementation) serves the service. */
  function hasActive(service: { readonly descriptor: { readonly id: string } }): boolean {
    return active.has(service.descriptor.id)
  }

  return { stage, reset, route, hasActive, setFailureHandler }
}
