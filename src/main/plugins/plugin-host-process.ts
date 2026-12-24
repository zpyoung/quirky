import type { RequestDependency, RequestScope } from './plugin-requests'
import { botAction, projectAlert } from '../../shared/plugins/plugin-workflows'
import type { PluginPreparation, PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import { fork, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  BUN_STANDALONE_INTERPRETER_ARGS,
  isBunCompiledExecutable
} from '../../shared/bun-compiled-executable'
import {
  PLUGIN_WORKER_INVOKE_TIMEOUT_MS,
  PLUGIN_WORKER_READY_TIMEOUT_MS,
  pluginWorkerChildMessageSchema,
  type PluginWorkerParentMessage
} from '../../shared/plugins/plugin-host-protocol'
import type { PluginCapabilityKind } from '../../shared/plugins/plugin-capabilities'
import type { PluginEventName } from '../../shared/plugins/plugin-manifest'
import type { PluginPanelActionOutcome } from '../../shared/plugins/plugin-panel-bridge'
import { buildPluginWorkerEnv } from './plugin-worker-env'
import { pipePluginWorkerOutput } from './plugin-worker-output-buffer'
import { DESKTOP_HOST_METHODS, isGenericHostContractMethod } from './plugin-host-contract-dispatch'
import { permitsRelatedProjectRead } from './plugin-related-project-reads'

// Grace between the shutdown message and SIGKILL: long enough for plugin
// cleanup, short enough that disable/quit never feels stuck.
const PLUGIN_WORKER_SHUTDOWN_GRACE_MS = 2_000
const PLUGIN_WORKER_EVENT_TIMEOUT_MS = 5 * 60_000
const PLUGIN_WORKER_MAX_PENDING_EVENTS = 64

export type PluginWorkerLogSink = (level: 'info' | 'warn' | 'error', line: string) => void

/** Executes a worker-originated host API call; the outcome is relayed back
 *  over the fork channel as a hostResult message. */
export type PluginWorkerHostCallExecutor = (
  method: string,
  params: unknown,
  scope?: RequestScope
) => Promise<PluginPanelActionOutcome>

export type PluginWorkerHandle = {
  /** Command ids the worker registered on activate (⊆ manifest commands). */
  commands: readonly string[]
  invokeCommand(
    commandId: string,
    args?: unknown,
    invocation?: PluginInvocation,
    dependency?: RequestDependency,
    hostScope?: RequestScope
  ): Promise<unknown>
  deliverEvent(
    event: PluginEventName,
    payload: unknown,
    acknowledge?: (success: boolean) => void
  ): void
  /** Milliseconds timestamp of the last completed work (for idle reap). */
  lastActivityAt(): number
  inFlightCount(): number
  dispose(): Promise<void>
  kill(): void
  onExit(callback: (code: number | null) => void): void
}

export type StartPluginWorkerOptions = {
  pluginId: string
  prepare?: PluginPreparation
  rootDir: string
  mainEntry: string
  /** Absolute path to the compiled plugin-host-entry.js, resolved by caller. */
  entryPath: string
  grantedCapabilities: readonly PluginCapabilityKind[]
  executeHostCall: PluginWorkerHostCallExecutor
  log: PluginWorkerLogSink
  readyTimeoutMs?: number
  invokeTimeoutMs?: number
  eventTimeoutMs?: number
  signal?: AbortSignal
}

/**
 * Resolves the compiled child entry from the app path. Mirrors
 * getDaemonEntryPath(): packaged apps must fork the asar-unpacked copy
 * because fork() cannot execute scripts from inside app.asar.
 */
export function resolvePluginHostEntryPath(appPath: string, isPackaged: boolean): string {
  const basePath = isPackaged ? appPath.replace('app.asar', 'app.asar.unpacked') : appPath
  const directEntryPath = join(basePath, 'plugin-host-entry.js')
  if (existsSync(directEntryPath)) {
    return directEntryPath
  }
  return join(basePath, 'out', 'main', 'plugin-host-entry.js')
}

type PendingCall = {
  dependency?: RequestDependency
  hostScope?: RequestScope
  caller?: PluginInvocation
  commandId: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export async function startPluginWorker(
  options: StartPluginWorkerOptions
): Promise<PluginWorkerHandle> {
  const { pluginId, rootDir, mainEntry, entryPath, log } = options
  const readyTimeoutMs = options.readyTimeoutMs ?? PLUGIN_WORKER_READY_TIMEOUT_MS
  const invokeTimeoutMs = options.invokeTimeoutMs ?? PLUGIN_WORKER_INVOKE_TIMEOUT_MS
  const eventTimeoutMs = options.eventTimeoutMs ?? PLUGIN_WORKER_EVENT_TIMEOUT_MS
  const tag = `[plugin:${pluginId}]`

  const child: ChildProcess = fork(entryPath, [], {
    // Why: ELECTRON_RUN_AS_NODE makes the forked Electron binary behave as
    // plain Node. The env is a scrubbed allowlist — never ...process.env,
    // which can carry shell-exported secrets into third-party code.
    env: buildPluginWorkerEnv(),
    // Why: inspector/loader flags from Quirky's own launch must never execute
    // inside third-party plugin workers.
    execArgv: isBunCompiledExecutable() ? [...BUN_STANDALONE_INTERPRETER_ARGS] : [],
    // Why: the protocol permits structured-clone values. Node's default JSON
    // fork serialization rejects BigInt, cycles, maps, and typed arrays.
    serialization: 'advanced',
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  })
  pipePluginWorkerOutput(child.stdout, 'info', log)
  pipePluginWorkerOutput(child.stderr, 'error', log)

  const pendingCommands = new Map<number, PendingCall>()
  const pendingEvents = new Map<
    number,
    { timer: ReturnType<typeof setTimeout>; acknowledge?: (success: boolean) => void }
  >()
  const exitCallbacks: ((code: number | null) => void)[] = []
  let nextCallId = 0
  let nextEventId = 0
  let exited = false
  let exitCode: number | null = null
  let disposed = false
  let lastActivityAt = Date.now()

  function sendToChild(message: PluginWorkerParentMessage): void {
    if (child.connected) {
      child.send(message)
    }
  }

  function rejectAllPending(reason: string): void {
    for (const [callId, entry] of pendingCommands) {
      clearTimeout(entry.timer)
      pendingCommands.delete(callId)
      entry.reject(new Error(reason))
    }
    for (const entry of pendingEvents.values()) {
      clearTimeout(entry.timer)
      entry.acknowledge?.(false)
    }
    pendingEvents.clear()
  }

  child.on('exit', (code) => {
    exited = true
    exitCode = code
    rejectAllPending(`${tag} worker exited before responding`)
    for (const callback of exitCallbacks) {
      callback(code)
    }
  })
  child.on('disconnect', () => {
    // Why: a worker can drop fork IPC while its event loop stays alive. Kill
    // it so the ensuing exit enters the normal supervision/backoff path.
    rejectAllPending(`${tag} worker disconnected before responding`)
    if (!exited) {
      child.kill('SIGKILL')
    }
  })

  const commands = await new Promise<string[]>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      fail(new Error(`${tag} worker did not become ready within ${readyTimeoutMs}ms`))
      child.kill('SIGKILL')
    }, readyTimeoutMs)
    function fail(error: Error): void {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        reject(error)
      }
    }
    const onAbort = (): void => {
      fail(new Error(`${tag} worker startup was cancelled`))
      child.kill('SIGKILL')
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', (error) => {
      const failure = new Error(`${tag} worker process error: ${error.message}`)
      fail(failure)
      child.kill('SIGKILL')
      // Why: fail() no-ops once ready; a post-ready channel fault must still
      // reject in-flight calls instead of letting each hit its own timeout.
      rejectAllPending(failure.message)
    })
    child.on('exit', (code) => fail(new Error(`${tag} worker exited before ready (code ${code})`)))
    child.on('message', (raw) => {
      const parsed = pluginWorkerChildMessageSchema.safeParse(raw)
      if (!parsed.success) {
        log('warn', 'ignoring malformed worker message')
        return
      }
      const message = parsed.data
      switch (message.type) {
        case 'ready': {
          if (!settled) {
            const expected = options.prepare
            if (
              expected &&
              (message.activationId !== expected.activationId ||
                (message.events?.length ?? 0) !== expected.events.length ||
                expected.events.some((event) => !message.events?.includes(event)) ||
                message.commands.length !== expected.commands.length ||
                expected.commands.some((id) => !message.commands.includes(id)))
            ) {
              fail(new Error('worker preparation does not match manifest'))
              child.kill('SIGKILL')
              return
            }
            settled = true
            clearTimeout(timer)
            options.signal?.removeEventListener('abort', onAbort)
            resolve(message.commands)
          }
          return
        }
        case 'commandResult': {
          const entry = pendingCommands.get(message.callId)
          if (!entry) {
            return
          }
          clearTimeout(entry.timer)
          pendingCommands.delete(message.callId)
          lastActivityAt = Date.now()
          if (message.ok) {
            entry.resolve(message.value)
          } else {
            entry.reject(new Error(message.error ?? 'plugin command failed'))
          }
          return
        }
        case 'eventAck': {
          const entry = pendingEvents.get(message.eventId)
          if (entry) {
            clearTimeout(entry.timer)
            entry.acknowledge?.(!message.failed)
            pendingEvents.delete(message.eventId)
          }
          lastActivityAt = Date.now()
          return
        }
        case 'hostCall': {
          const invocation =
            message.invocationId === undefined
              ? undefined
              : pendingCommands.get(message.invocationId)
          if (message.method === 'projectAlerts.send' || message.method === 'botItems.execute') {
            const schema = message.method === 'botItems.execute' ? botAction : projectAlert
            const jobRequest = schema.safeParse(message.params)
            const caller = invocation?.caller
            if (
              !jobRequest.success ||
              caller?.kind !== 'job' ||
              caller.subject !== jobRequest.data.lease.jobId ||
              !caller.projectKeys.includes(jobRequest.data.projectKey)
            ) {
              sendToChild({
                type: 'hostResult',
                callId: message.callId,
                ok: false,
                errorCode: 'capability_denied',
                error: 'scope_denied'
              })
              return
            }
          }
          const readOnly = invocation && options.prepare?.readOnly?.includes(invocation.commandId)
          if (
            options.prepare &&
            (((message.method === 'requests.send' ||
              message.method === 'availability.check' ||
              message.method === 'botItems.list' ||
              message.method === 'repositoryReviews.inspect' ||
              message.method === 'executionSnapshots.readState' ||
              message.method === 'executionSnapshots.run' ||
              message.method === 'agentUsage.changes' ||
              message.method === 'agentUsage.session' ||
              message.method.startsWith('workspaces.') ||
              message.method.startsWith('sessions.') ||
              message.method.startsWith('executionLeases.') ||
              message.method.startsWith('ownerApprovals.') ||
              message.method.startsWith('sourceSnapshots.') ||
              message.method.startsWith('fileReferences.')) &&
              (!invocation?.caller ||
                (invocation.caller.kind !== 'desktop' &&
                  DESKTOP_HOST_METHODS.has(message.method)) ||
                (invocation.caller.kind === 'plugin' &&
                  !isGenericHostContractMethod(message.method) &&
                  message.method !== 'executionSnapshots.readState' &&
                  !(
                    ['executionSnapshots.run', 'repositoryReviews.inspect'].includes(
                      message.method
                    ) &&
                    message.params &&
                    typeof message.params === 'object' &&
                    'scope' in message.params
                  ) &&
                  (message.method !== 'requests.send' || !invocation.dependency)) ||
                !message.params ||
                typeof message.params !== 'object' ||
                !('projectKey' in message.params) ||
                typeof message.params.projectKey !== 'string' ||
                (!invocation.caller.projectKeys.includes(message.params.projectKey) &&
                  !permitsRelatedProjectRead(
                    invocation.caller,
                    message.method,
                    message.params.projectKey
                  )))) ||
              (invocation && options.prepare.workflows?.includes(invocation.commandId)) ||
              (readOnly &&
                ![
                  'storage.get',
                  'storage.keys',
                  'availability.check',
                  'botItems.list',
                  'repositoryReviews.inspect',
                  'executionSnapshots.readState',
                  'agentUsage.changes',
                  'agentUsage.session',
                  'sourceSnapshots.open',
                  'sourceSnapshots.list',
                  'sourceSnapshots.read',
                  'sourceSnapshots.close',
                  'fileReferences.inspect',
                  'workspaces.inspect',
                  'workspaces.readFile',
                  'sessions.inspect',
                  'sessions.agents',
                  'sessions.list',
                  'executionLeases.status',
                  'ownerApprovals.changes',
                  'projects.catalog',
                  'profile.directory',
                  'records.get',
                  'records.list',
                  'agents.completed',
                  'agents.inspect'
                ].includes(message.method)) ||
              (message.method === 'panels.publish' ||
              (message.eventId !== undefined &&
                [
                  'records.get',
                  'records.commit',
                  'jobs.enqueue',
                  'projects.catalog',
                  'profile.directory'
                ].includes(message.method))
                ? message.eventId === undefined || !pendingEvents.has(message.eventId)
                : message.invocationId === undefined || !invocation))
          ) {
            sendToChild({
              type: 'hostResult',
              callId: message.callId,
              ok: false,
              errorCode: 'stale_generation',
              error: 'no active command'
            })
            return
          }
          lastActivityAt = Date.now()
          // Host API calls from the worker: gate + execute in main, then
          // relay the outcome. Never throws — errors become outcomes.
          const invocationId = message.invocationId
          const scope =
            (message.method === 'requests.send' ||
              message.method === 'executionSnapshots.readState' ||
              message.method === 'executionSnapshots.run' ||
              message.method === 'sessions.launch' ||
              message.method.startsWith('sourceSnapshots.') ||
              message.method.startsWith('fileReferences.') ||
              message.method === 'repositoryReviews.inspect') &&
            invocation &&
            invocationId !== undefined
              ? {
                  dependency: invocation.dependency,
                  authorizeSessionLaunch: invocation.hostScope?.authorizeSessionLaunch,
                  check: () => {
                    invocation.hostScope?.check()
                    // admission survives command completion; dependency hops still need a live caller.
                    if (
                      disposed ||
                      exited ||
                      !child.connected ||
                      ((message.method === 'requests.send' ||
                        message.method.startsWith('sourceSnapshots.') ||
                        message.method.startsWith('fileReferences.')) &&
                        pendingCommands.get(invocationId) !== invocation)
                    ) {
                      throw new Error('stale_generation')
                    }
                  }
                }
              : undefined
          void options.executeHostCall(message.method, message.params, scope).then((outcome) => {
            lastActivityAt = Date.now()
            sendToChild(
              outcome.ok
                ? { type: 'hostResult', callId: message.callId, ok: true, value: outcome.value }
                : {
                    type: 'hostResult',
                    callId: message.callId,
                    ok: false,
                    errorCode: outcome.code,
                    error: outcome.error
                  }
            )
          })
          return
        }
        case 'log': {
          log(message.level, message.message)
          return
        }
        case 'fatal': {
          fail(new Error(`${tag} worker crashed: ${message.error}`))
          rejectAllPending(`${tag} worker crashed: ${message.error}`)
          child.kill('SIGKILL')
        }
      }
    })
    sendToChild({
      type: 'init',
      pluginId,
      pluginRoot: rootDir,
      ...(options.prepare ? { prepare: options.prepare } : {}),
      mainEntry,
      grantedCapabilities: [...options.grantedCapabilities]
    })
    if (options.signal?.aborted) {
      onAbort()
    }
  })

  return {
    commands,
    invokeCommand(commandId, args, invocation, dependency, hostScope) {
      if (exited || disposed) {
        return Promise.reject(new Error(`${tag} worker is not running`))
      }
      const callId = nextCallId++
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingCommands.delete(callId)
          reject(new Error(`${tag} ${commandId} timed out after ${invokeTimeoutMs}ms`))
        }, invokeTimeoutMs)
        pendingCommands.set(callId, {
          caller: invocation,
          dependency,
          hostScope,
          commandId,
          resolve,
          reject,
          timer
        })
        sendToChild({
          type: 'invokeCommand',
          callId,
          commandId,
          args,
          ...(invocation ? { invocation } : {})
        })
      })
    },
    deliverEvent(event, payload, acknowledge) {
      if (exited || disposed) {
        acknowledge?.(false)
        return
      }
      if (pendingEvents.size >= PLUGIN_WORKER_MAX_PENDING_EVENTS) {
        acknowledge?.(false)
        log('error', `${tag} exceeded the pending event limit`)
        child.kill('SIGKILL')
        return
      }
      lastActivityAt = Date.now()
      const eventId = nextEventId++
      const timer = setTimeout(() => {
        pendingEvents.delete(eventId)
        acknowledge?.(false)
        log('error', `${tag} ${event} did not finish within ${eventTimeoutMs}ms`)
        child.kill('SIGKILL')
      }, eventTimeoutMs)
      pendingEvents.set(eventId, { timer, acknowledge })
      sendToChild({ type: 'deliverEvent', eventId, event, payload })
    },
    lastActivityAt: () => lastActivityAt,
    inFlightCount: () => pendingCommands.size + pendingEvents.size,
    async dispose() {
      if (disposed) {
        return
      }
      disposed = true
      if (exited) {
        return
      }
      sendToChild({ type: 'shutdown' })
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          child.kill('SIGKILL')
        }, PLUGIN_WORKER_SHUTDOWN_GRACE_MS)
        child.once('exit', () => {
          clearTimeout(killTimer)
          resolve()
        })
        if (exited) {
          clearTimeout(killTimer)
          resolve()
        }
      })
    },
    kill() {
      child.kill('SIGKILL')
    },
    onExit(callback) {
      if (exited) {
        callback(exitCode)
      } else {
        exitCallbacks.push(callback)
      }
    }
  }
}
