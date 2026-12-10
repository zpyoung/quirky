import { LazyWorkerThreadHost, type WorkerThreadFactory } from '../lazy-worker-thread-host'
import {
  isUsageScanWorkerProgress,
  type UsageScanWorkerMessage,
  type UsageScanWorkerRequest,
  type UsageScanWorkerRequestBody,
  type UsageScanWorkerResponse
} from './usage-scan-worker-protocol'

type Call = {
  request: UsageScanWorkerRequest
  timeoutMs: number
  timer?: NodeJS.Timeout
  resolve: (response: UsageScanWorkerResponse) => void
  reject: (error: Error) => void
}

export class UsageScanRequestScheduler {
  private readonly active = new Map<number, Call>()
  private readonly queued: Call[] = []
  private readonly host: LazyWorkerThreadHost<UsageScanWorkerMessage>
  private nextId = 0
  private deaths = 0
  private waitingForExit = false
  private stopped = false

  constructor(
    private readonly options: {
      factory: WorkerThreadFactory
      parallelProviders: boolean
      idleTeardownMs: number
      maxConsecutiveDeaths: number
      createUnavailableError: (message: string) => Error
      onUnavailable: (error: unknown) => void
    }
  ) {
    this.host = new LazyWorkerThreadHost({
      factory: options.factory,
      idleTeardownMs: options.idleTeardownMs,
      onMessage: (message) => this.onMessage(message),
      onError: (error) => this.onFault(error),
      onExit: (code) => this.onFault(new Error(`Usage scan worker exited with code ${code}`)),
      isIdle: () => this.active.size === 0 && this.queued.length === 0,
      onUnavailable: options.onUnavailable,
      awaitRetirement: true
    })
  }

  dispatch(body: UsageScanWorkerRequestBody, timeoutMs: number): Promise<UsageScanWorkerResponse> {
    if (this.stopped) {
      return Promise.reject(new Error('Usage scan worker is stopping.'))
    }
    if (this.active.size === 0 && this.queued.length === 0) {
      this.deaths = 0
    }
    const { promise, resolve, reject } = Promise.withResolvers<UsageScanWorkerResponse>()
    this.queued.push({ request: { ...body, id: this.nextId++ }, timeoutMs, resolve, reject })
    this.pump()
    return promise
  }

  async dispose(): Promise<void> {
    this.stopped = true
    this.host.destroy()
    const error = new Error('Usage scan worker is stopping.')
    this.rejectActive(error)
    this.rejectQueued(error)
    await this.host.retired()
  }

  private pump(): void {
    if (this.stopped) {
      return
    }
    if (!this.queued.length) {
      if (!this.active.size) {
        this.host.scheduleIdleTeardown()
      }
      return
    }
    if (this.host.isRetiring) {
      if (!this.waitingForExit) {
        this.waitingForExit = true
        void this.host.retired().then(() => {
          this.waitingForExit = false
          this.pump()
        })
      }
      return
    }
    while (this.queued.length) {
      const index = this.eligibleIndex()
      if (index < 0) {
        return
      }
      const worker = this.host.ensure()
      if (!worker) {
        this.rejectQueued(this.options.createUnavailableError('worker spawn failed'))
        return
      }
      const [call] = this.queued.splice(index, 1)
      this.active.set(call.request.id, call)
      this.host.clearIdleTimer()
      this.armDeadline(call)
      try {
        worker.postMessage(call.request)
      } catch (error) {
        this.onFault(error instanceof Error ? error : new Error(String(error)))
        return
      }
    }
  }

  private eligibleIndex(): number {
    if (!this.active.size) {
      return 0
    }
    if (!this.options.parallelProviders) {
      return -1
    }
    const busy = new Set<string>()
    for (const { request } of this.active.values()) {
      if (request.operation === 'splitCacheFile') {
        return -1
      }
      busy.add(request.providerId)
    }
    // A migration is an exclusive FIFO barrier; separate providers never share cache files.
    for (const [index, { request }] of this.queued.entries()) {
      if (request.operation === 'splitCacheFile') {
        return -1
      }
      if (!busy.has(request.providerId)) {
        return index
      }
    }
    return -1
  }

  private armDeadline(call: Call): void {
    clearTimeout(call.timer)
    call.timer = setTimeout(() => {
      this.onFault(new Error(`Usage scan worker reported no progress for ${call.timeoutMs}ms`))
    }, call.timeoutMs)
    call.timer.unref()
  }

  private onMessage(message: UsageScanWorkerMessage): void {
    const call = this.active.get(message.id)
    if (!call) {
      return
    }
    if (isUsageScanWorkerProgress(message)) {
      this.armDeadline(call)
      return
    }
    this.deaths = 0
    this.active.delete(message.id)
    clearTimeout(call.timer)
    call.resolve(message)
    this.pump()
  }

  private onFault(error: Error): void {
    const hadActive = this.active.size > 0
    this.host.destroy()
    this.rejectActive(error)
    if (hadActive && ++this.deaths >= this.options.maxConsecutiveDeaths) {
      this.rejectQueued(new Error(`Usage scan worker crashed repeatedly (${error.message})`))
    }
    this.pump()
  }

  private rejectActive(error: Error): void {
    for (const call of this.active.values()) {
      clearTimeout(call.timer)
      call.reject(error)
    }
    this.active.clear()
  }

  private rejectQueued(error: Error): void {
    for (const call of this.queued) {
      call.reject(error)
    }
    this.queued.length = 0
  }
}
