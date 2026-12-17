import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  LOCAL_MODULE_FONT_WORKER_ID,
  type LocalModuleBuild,
  type LocalModuleCompiledEntry
} from '../../shared/local-modules/artifacts'
import { nextPluginWorkerGeneration } from '../plugins/plugin-worker-generation-retention'
import { pluginWorkerErrorText } from '../plugins/plugin-worker-lifecycle'
import { PluginWorkerSlotPool } from '../plugins/plugin-worker-slot-pool'
import { currentWorkerEntryLayout, resolveWorkerThreadEntryPath } from '../worker-thread-entry-path'
import { run as installedFontList } from './font-list.worker'
import type { FontWorkerData, FontWorkerRequest } from './worker-entry'

const WORKER_ENTRY = 'local-module-worker-entry.js'
const STARTUP_TIMEOUT_MS = 5_000
const REQUEST_TIMEOUT_MS = 60_000
const DRAIN_TIMEOUT_MS = 10_000
const MAX_WORKER_GENERATIONS = 4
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

type FontInput = string[] | Promise<string[]>
type WorkerFailureHandler = (error: LocalModuleWorkerError, hash: string) => void
type WorkerStage = { controller: AbortController; candidate?: FontWorkerGeneration }
type StagedWorkers = { commit(): void; discard(): void }

type PendingRequest = {
  resolve: (values: string[]) => void
  reject: (error: unknown) => void
  timer: NodeJS.Timeout
}

function isFontList(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > 65_536) {
    return false
  }
  let length = 0
  for (const name of value) {
    if (typeof name !== 'string' || name.length === 0) {
      return false
    }
    length += name.length
    if (length > 8 * 1024 * 1024) {
      return false
    }
  }
  return true
}

class FontWorkerGeneration {
  private readonly startup = Promise.withResolvers<void>()
  readonly ready = this.startup.promise
  private readonly pending = new Map<number, PendingRequest>()
  private startupTimer: NodeJS.Timeout | undefined
  private drainTimer: NodeJS.Timeout | undefined
  private sequence = 0
  private stopped: LocalModuleWorkerError | undefined

  constructor(
    readonly hash: string,
    private readonly generation: number,
    private readonly worker: Worker,
    private readonly onFailure: (
      worker: FontWorkerGeneration,
      error: LocalModuleWorkerError
    ) => void
  ) {
    this.startupTimer = setTimeout(
      () => this.fail('did not become ready'),
      STARTUP_TIMEOUT_MS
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

  run(input: FontInput): Promise<string[]> {
    if (this.stopped) {
      return Promise.reject(this.stopped)
    }
    if (this.pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(
        new LocalModuleWorkerError(LOCAL_MODULE_FONT_WORKER_ID, 'too many pending font requests')
      )
    }
    const id = ++this.sequence
    const { promise, resolve, reject } = Promise.withResolvers<string[]>()
    const timer = setTimeout(() => this.fail(`request ${id} timed out`), REQUEST_TIMEOUT_MS).unref()
    this.pending.set(id, { resolve, reject, timer })
    const send = (values: string[]): void => {
      if (this.pending.has(id)) {
        const request: FontWorkerRequest = { id, values }
        try {
          this.worker.postMessage(request)
        } catch (error) {
          this.fail(pluginWorkerErrorText(error))
        }
      }
    }
    if (Array.isArray(input)) {
      send(input)
    } else {
      void input.then(send, (error: unknown) => this.take(id)?.reject(error))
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
      LOCAL_MODULE_FONT_WORKER_ID,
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
        if ('value' in message && isFontList(message.value)) {
          this.take(message.id)?.resolve(message.value)
          return
        }
        this.fail('returned an invalid font list')
        return
      }
    }
    this.fail('sent an incompatible worker response')
  }
}

function fontModule(modules: LocalModuleBuild['modules']): LocalModuleCompiledEntry | undefined {
  let selected: LocalModuleCompiledEntry | undefined
  for (const module of modules) {
    if (module.kind !== 'worker' && module.id !== LOCAL_MODULE_FONT_WORKER_ID) {
      continue
    }
    if (
      selected ||
      module.id !== LOCAL_MODULE_FONT_WORKER_ID ||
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
    selected = module
  }
  return selected
}

export function createWorkerRouter({
  entryPath,
  drainTimeoutMs = DRAIN_TIMEOUT_MS
}: { entryPath?: string; drainTimeoutMs?: number } = {}) {
  const generations = new Map<string, number>()
  const slots = new PluginWorkerSlotPool(MAX_WORKER_GENERATIONS)
  let active: FontWorkerGeneration | undefined
  let staging: WorkerStage | undefined
  let onFailure: WorkerFailureHandler | undefined

  function reportFailure(worker: FontWorkerGeneration, error: LocalModuleWorkerError): void {
    const handler = onFailure
    if (handler) {
      queueMicrotask(() => {
        if (handler === onFailure) {
          handler(error, worker.hash)
        }
      })
    }
  }

  async function stageWorkers(modules: LocalModuleBuild['modules']): Promise<StagedWorkers> {
    const module = fontModule(modules)
    if (staging) {
      throw new LocalModuleWorkerError(
        LOCAL_MODULE_FONT_WORKER_ID,
        'another worker revision is already staged'
      )
    }
    const stage: WorkerStage = { controller: new AbortController() }
    staging = stage
    const previous = active

    function requireCurrentStage(): void {
      if (staging !== stage) {
        throw new LocalModuleWorkerError(LOCAL_MODULE_FONT_WORKER_ID, 'worker stage was superseded')
      }
    }

    try {
      if (module && previous?.hash !== module.hash) {
        const directory = await mkdtemp(join(tmpdir(), 'quirky-local-module-'))
        try {
          const path = join(directory, 'module.cjs')
          await writeFile(path, module.body, { mode: 0o400, flag: 'wx' })
          requireCurrentStage()
          const slotSignal = AbortSignal.any([
            stage.controller.signal,
            AbortSignal.timeout(STARTUP_TIMEOUT_MS)
          ])
          const slot = await slots.acquire(slotSignal).catch(() => {
            requireCurrentStage()
            throw new LocalModuleWorkerError(
              LOCAL_MODULE_FONT_WORKER_ID,
              'timed out waiting for older generations to exit'
            )
          })
          try {
            requireCurrentStage()
            const workerData: FontWorkerData = { path, hash: module.hash }
            const worker = new Worker(
              entryPath ??
                resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY),
              { workerData, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 } }
            )
            worker.once('exit', slot.release)
            stage.candidate = new FontWorkerGeneration(
              module.hash,
              nextPluginWorkerGeneration(LOCAL_MODULE_FONT_WORKER_ID, generations),
              worker,
              (failed, error) => {
                if (active === failed) {
                  active = undefined
                  reportFailure(failed, error)
                }
              }
            )
            await stage.candidate.ready
          } finally {
            if (!stage.candidate) {
              slot.release()
            }
          }
        } finally {
          // The entry has loaded the private CJS file before it acknowledges readiness.
          await rm(directory, { recursive: true, force: true })
        }
      }
      requireCurrentStage()
      const next = module ? (stage.candidate ?? previous) : undefined
      if (next?.failure) {
        throw next.failure
      }
      return {
        commit() {
          if (staging !== stage) {
            return
          }
          staging = undefined
          if (next?.failure) {
            if (next !== previous) {
              reportFailure(next, next.failure)
            }
            return
          }
          const retired = active
          active = next
          if (retired !== next) {
            retired?.retire(drainTimeoutMs)
          }
        },
        discard() {
          if (staging === stage) {
            staging = undefined
            stage.candidate?.close('stage was discarded')
          }
        }
      }
    } catch (error) {
      if (staging === stage) {
        staging = undefined
      }
      stage.candidate?.close('stage failed')
      if (error instanceof LocalModuleWorkerError) {
        throw error
      }
      throw new LocalModuleWorkerError(LOCAL_MODULE_FONT_WORKER_ID, pluginWorkerErrorText(error))
    }
  }

  function resetWorkers(): void {
    const staged = staging
    const retired = active
    staging = undefined
    active = undefined
    staged?.controller.abort()
    staged?.candidate?.close('stage was reset')
    retired?.retire(drainTimeoutMs)
  }

  function routeFontList(input: FontInput): string[] | Promise<string[]> {
    if (active) {
      return active.run(input)
    }
    return Array.isArray(input) ? installedFontList(input) : input.then(installedFontList)
  }

  function setWorkerFailureHandler(handler: WorkerFailureHandler | undefined): void {
    onFailure = handler
  }

  return { stageWorkers, resetWorkers, routeFontList, setWorkerFailureHandler }
}

export const { stageWorkers, resetWorkers, routeFontList, setWorkerFailureHandler } =
  createWorkerRouter()
