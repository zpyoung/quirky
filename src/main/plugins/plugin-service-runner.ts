import { randomBytes } from 'node:crypto'
import { access, constants, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import {
  matchServiceEnvNames,
  type PluginServiceContribution
} from '../../shared/plugins/plugin-service-manifest'
import type { ProviderProcessExit } from '../provider-process/managed-provider-process'
import { PluginServiceBackoff, SERVICE_HEALTHY_RESET_MS } from './plugin-service-backoff'
import { buildPluginServiceEnv } from './plugin-service-env'
import { startPluginServiceEvents, type PluginServiceSseEvent } from './plugin-service-events'
import type { PluginServicePidLedger } from './plugin-service-pid-ledger'
import { startPluginServiceProcess, type PluginServiceProcess } from './plugin-service-process'
import {
  allocateFreeLoopbackPort,
  findPortListener,
  probeServiceHealth,
  startServiceHealthPoll,
  waitForServiceReady,
  SERVICE_HEALTH_TIMEOUT_MS,
  type ServiceEndpoint
} from './plugin-service-readiness'
import type { PluginListServiceEntry } from './plugin-list-projection'

export type PluginServiceState = PluginListServiceEntry['state']

export type PluginServiceRunnerDeps = {
  pluginKey: string
  rootDir: string
  service: PluginServiceContribution
  dataDir: string
  resolveLoginShellEnv: () => Promise<NodeJS.ProcessEnv>
  readSecret: (name: string) => string | null
  /** Names of every stored secret, so wildcard patterns can match secrets absent from the shell. */
  listSecretNames?: () => string[]
  ledgerId?: string
  ledger: PluginServicePidLedger
  /** Resolves once the startup ledger sweep has finished; no service starts before it. */
  awaitSweep: () => Promise<void>
  log: (level: 'info' | 'warn' | 'error', line: string) => void
  onChange: () => void
  onStatus: (state: PluginServiceState, detail?: string) => void
  onEvent: (event: PluginServiceSseEvent) => void
  startProcess?: typeof startPluginServiceProcess
}

type Attempt = {
  abort: AbortController
  process: PluginServiceProcess | null
  endpoint: ServiceEndpoint | null
  phase: 'starting' | 'running'
  exit: ProviderProcessExit | null
  done: boolean
  stopHealth: (() => void) | null
  stopEvents: (() => void) | null
  resetTimer: NodeJS.Timeout | null
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function resolveCommandPath(
  command: string,
  rootDir: string,
  pathValue: string | undefined
): Promise<string | null> {
  if (command.includes('/')) {
    const absolute = isAbsolute(command) ? command : resolve(rootDir, command)
    return (await isExecutableFile(absolute)) ? absolute : null
  }
  for (const dir of (pathValue ?? '').split(':')) {
    if (dir && (await isExecutableFile(join(dir, command)))) {
      return join(dir, command)
    }
  }
  return null
}

function describeExit(exit: ProviderProcessExit): string {
  return exit.signal ? `killed by ${exit.signal}` : `exited with code ${exit.code ?? 'unknown'}`
}

/** One service's lifecycle: start, readiness, health, crash backoff and stop. */
export class PluginServiceRunner {
  private state: PluginServiceState = 'stopped'
  private readonly backoff = new PluginServiceBackoff()
  private nextRetryAt: number | null = null
  private lastError: string | null = null
  private lastStderr: string[] = []
  private resolvedCommand: string | null = null
  private envEntries: PluginListServiceEntry['env'] = []
  private desired = false
  private attempt: Attempt | null = null
  private retryTimer: NodeJS.Timeout | null = null
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: PluginServiceRunnerDeps) {}

  get wantsToRun(): boolean {
    return this.desired
  }

  get serviceId(): string {
    return this.deps.service.id
  }

  get contribution(): PluginServiceContribution {
    return this.deps.service
  }

  snapshot(): PluginListServiceEntry {
    const { service } = this.deps
    return {
      id: service.id,
      command: service.command,
      args: service.args,
      resolvedCommand: this.resolvedCommand,
      env: this.envEntries,
      state: this.state,
      consecutiveFailures: this.backoff.consecutiveFailures,
      nextRetryAt: this.nextRetryAt,
      lastError: this.lastError,
      stderrTail: this.attempt?.process?.stderrTail() ?? this.lastStderr
    }
  }

  /** The loopback endpoint while the service is running, else null. */
  endpoint(): ServiceEndpoint | null {
    return this.state === 'running' ? (this.attempt?.endpoint ?? null) : null
  }

  /** Starts the service; a no-op when it is already wanted running. */
  start(): Promise<void> {
    if (this.desired) {
      return this.queue
    }
    this.desired = true
    return this.enqueue(() => this.startAttempt())
  }

  stop(): Promise<void> {
    this.desired = false
    this.abandonCurrentAttempt()
    this.clearRetryTimer()
    return this.enqueue(async () => {
      await this.stopCurrentAttempt()
      this.nextRetryAt = null
      this.setState('stopped')
    })
  }

  /** Restarts at once, keeping the failure count. */
  restart(): Promise<void> {
    this.desired = true
    this.abandonCurrentAttempt()
    this.clearRetryTimer()
    return this.enqueue(async () => {
      await this.stopCurrentAttempt()
      await this.startAttempt()
    })
  }

  /** Re-reads the env and command resolution for display without starting anything. */
  async refreshPreview(): Promise<void> {
    const loginEnv = await this.deps.resolveLoginShellEnv()
    const { entries } = this.resolveEnv(loginEnv)
    this.envEntries = entries
    this.resolvedCommand = await resolveCommandPath(
      this.deps.service.command,
      this.deps.rootDir,
      loginEnv.PATH
    )
    this.deps.onChange()
  }

  /** Marks the attempt as ours to stop so its exit is not counted as a crash. */
  private abandonCurrentAttempt(): void {
    if (this.attempt) {
      this.attempt.done = true
      this.attempt.abort.abort()
    }
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const next = this.queue.then(operation)
    this.queue = next.catch((error) => {
      this.deps.log('error', `service ${this.serviceId} lifecycle error: ${String(error)}`)
    })
    return this.queue
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  private setState(state: PluginServiceState): void {
    const changed = this.state !== state
    this.state = state
    if (changed) {
      this.deps.log('info', `service ${this.serviceId}: ${state}`)
      const detail = state === 'failed' || state === 'restarting' ? this.lastError : null
      this.deps.onStatus(state, detail ?? undefined)
    }
    this.deps.onChange()
  }

  private resolveEnv(loginEnv: NodeJS.ProcessEnv): {
    secrets: Record<string, string>
    entries: PluginListServiceEntry['env']
  } {
    const patterns = this.deps.service.env
    const candidates = new Set([
      ...patterns.filter((pattern) => !pattern.endsWith('*')),
      ...matchServiceEnvNames(patterns, loginEnv),
      ...matchServiceEnvNames(
        patterns,
        Object.fromEntries((this.deps.listSecretNames?.() ?? []).map((name) => [name, '']))
      )
    ])
    const secrets: Record<string, string> = {}
    for (const name of candidates) {
      const value = this.deps.readSecret(name)
      if (value !== null) {
        secrets[name] = value
      }
    }
    const entries: PluginListServiceEntry['env'] = []
    const seen = new Set<string>()
    for (const pattern of patterns) {
      const names = pattern.endsWith('*')
        ? [...candidates].filter((name) => name.startsWith(pattern.slice(0, -1)))
        : [pattern]
      for (const name of names.length > 0 ? names : [pattern]) {
        if (seen.has(name)) {
          continue
        }
        seen.add(name)
        const source = name in secrets ? 'secret' : loginEnv[name] !== undefined ? 'shell' : 'unset'
        entries.push({ name, source, pattern })
      }
    }
    return { secrets, entries }
  }

  private isCurrent(attempt: Attempt): boolean {
    return this.attempt === attempt && this.desired
  }

  /** True when the attempt was aborted; an exit-caused abort is then reported as a failure. */
  private async bail(attempt: Attempt): Promise<boolean> {
    if (!attempt.abort.signal.aborted) {
      return false
    }
    if (attempt.exit && this.isCurrent(attempt)) {
      await this.failAttempt(attempt, describeExit(attempt.exit))
    }
    return true
  }

  private async startAttempt(): Promise<void> {
    if (!this.desired) {
      return
    }
    this.clearRetryTimer()
    this.nextRetryAt = null
    await this.deps.awaitSweep()
    if (!this.desired) {
      return
    }
    const attempt: Attempt = {
      abort: new AbortController(),
      process: null,
      endpoint: null,
      phase: 'starting',
      exit: null,
      done: false,
      stopHealth: null,
      stopEvents: null,
      resetTimer: null
    }
    this.attempt = attempt
    this.setState('starting')
    try {
      await this.launch(attempt)
    } catch (error) {
      await this.failAttempt(attempt, error instanceof Error ? error.message : String(error))
    }
  }

  private async launch(attempt: Attempt): Promise<void> {
    const { service, pluginKey, rootDir, dataDir } = this.deps
    const loginEnv = await this.deps.resolveLoginShellEnv()
    const resolvedCommand = await resolveCommandPath(service.command, rootDir, loginEnv.PATH)
    if (await this.bail(attempt)) {
      return
    }
    this.resolvedCommand = resolvedCommand
    if (!resolvedCommand) {
      throw new Error(`command not found: ${service.command}`)
    }
    let port: number | undefined
    if (typeof service.port === 'number') {
      const listener = await findPortListener(service.port)
      if (listener) {
        throw new Error(`port ${service.port} in use by ${listener.command} (pid ${listener.pid})`)
      }
      port = service.port
    } else if (service.port === 'auto') {
      port = await allocateFreeLoopbackPort()
    }
    if (await this.bail(attempt)) {
      return
    }
    const token = randomBytes(32).toString('base64url')
    const { secrets, entries } = this.resolveEnv(loginEnv)
    this.envEntries = entries
    const env = buildPluginServiceEnv({
      loginShellEnv: loginEnv,
      secrets,
      patterns: service.env,
      port: service.port === 'auto' ? port : undefined,
      token,
      dataDir
    })
    attempt.endpoint = port === undefined ? null : { port, token }
    const proc = (this.deps.startProcess ?? startPluginServiceProcess)(
      { command: resolvedCommand, args: service.args, cwd: rootDir, env },
      (stream, line) =>
        this.deps.log(stream === 'stderr' ? 'warn' : 'info', `[${service.id}] ${line}`)
    )
    this.backoff.clearHealthy()
    attempt.process = proc
    proc.onExit((exit) => this.handleExit(attempt, exit))
    const pgid = await proc.groupReported
    if (pgid !== null && proc.supervisorPid !== undefined) {
      try {
        this.deps.ledger.add(pluginKey, {
          serviceId: this.deps.ledgerId ?? service.id,
          supervisorPid: proc.supervisorPid,
          servicePgid: pgid,
          resolvedCommand,
          args: service.args,
          startedAt: Date.now()
        })
      } catch (error) {
        this.deps.log('warn', `service ${service.id}: pid ledger write failed: ${String(error)}`)
      }
    }
    if (await this.bail(attempt)) {
      return
    }
    if (proc.exited) {
      await this.failAttempt(attempt, attempt.exit ? describeExit(attempt.exit) : 'exited')
      return
    }
    const ready = await waitForServiceReady({
      endpoint: attempt.endpoint,
      healthPath: service.health?.path,
      signal: attempt.abort.signal
    })
    if (ready === 'timeout') {
      await this.failAttempt(attempt, 'not ready after 30 s')
      return
    }
    if (await this.bail(attempt)) {
      return
    }
    this.markRunning(attempt)
  }

  private markRunning(attempt: Attempt): void {
    const { service } = this.deps
    attempt.phase = 'running'
    this.backoff.markHealthy(Date.now())
    this.lastError = null
    const endpoint = attempt.endpoint
    if (endpoint && service.health) {
      const healthPath = service.health.path
      attempt.stopHealth = startServiceHealthPoll({
        probe: () => probeServiceHealth(endpoint, healthPath, SERVICE_HEALTH_TIMEOUT_MS),
        onUnhealthy: () => void this.failAttempt(attempt, 'health check failed 3 times in a row')
      })
    }
    if (endpoint && service.events) {
      attempt.stopEvents = startPluginServiceEvents({
        endpoint,
        path: service.events.path,
        onEvent: this.deps.onEvent,
        log: (message) => this.deps.log('warn', `service ${service.id}: ${message}`)
      })
    }
    attempt.resetTimer = setTimeout(() => {
      if (this.backoff.resetIfHealthy(Date.now())) {
        this.deps.onChange()
      }
    }, SERVICE_HEALTHY_RESET_MS)
    attempt.resetTimer.unref()
    this.setState('running')
  }

  private handleExit(attempt: Attempt, exit: ProviderProcessExit): void {
    attempt.exit = exit
    if (attempt.done) {
      return
    }
    if (attempt.phase === 'starting') {
      attempt.abort.abort()
      return
    }
    void this.failAttempt(attempt, describeExit(exit))
  }

  private teardown(attempt: Attempt): void {
    attempt.stopHealth?.()
    attempt.stopEvents?.()
    if (attempt.resetTimer) {
      clearTimeout(attempt.resetTimer)
    }
    attempt.stopHealth = attempt.stopEvents = attempt.resetTimer = null
    attempt.abort.abort()
  }

  private async stopProcess(attempt: Attempt): Promise<void> {
    if (!attempt.process) {
      return
    }
    this.lastStderr = attempt.process.stderrTail()
    try {
      await attempt.process.stop()
    } catch (error) {
      this.deps.log('error', `service ${this.serviceId}: stop failed: ${String(error)}`)
      this.lastError = `stop failed: ${error instanceof Error ? error.message : String(error)}`
      return
    }
    this.deps.ledger.remove(this.deps.pluginKey, this.deps.ledgerId ?? this.serviceId)
  }

  private async stopCurrentAttempt(): Promise<void> {
    const attempt = this.attempt
    this.attempt = null
    if (!attempt) {
      return
    }
    attempt.done = true
    this.teardown(attempt)
    await this.stopProcess(attempt)
  }

  /** Counts a crash, stops whatever is left of the process, and schedules the restart. */
  private async failAttempt(attempt: Attempt, reason: string): Promise<void> {
    if (attempt.done) {
      return
    }
    attempt.done = true
    this.teardown(attempt)
    this.lastError = reason
    await this.stopProcess(attempt)
    if (!this.isCurrent(attempt)) {
      return
    }
    this.attempt = null
    const delay = this.backoff.recordFailure(Date.now())
    this.nextRetryAt = Date.now() + delay
    this.setState(this.backoff.failed ? 'failed' : 'restarting')
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.enqueue(() => this.startAttempt())
    }, delay)
    this.retryTimer.unref()
  }
}
