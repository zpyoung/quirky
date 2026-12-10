import { MessageChannelMain, utilityProcess } from 'electron'
import type { Store } from '../persistence'
import { claudeProfileTranscriptDirs } from '../claude-usage/transcript-file-discovery'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/durable-crash-breadcrumb'
import { currentWorkerEntryLayout, resolveWorkerThreadEntryPath } from '../worker-thread-entry-path'
import {
  USAGE_UTILITY_PROCESS_NAME,
  USAGE_SERVICE_ENTRY_FILENAME,
  USAGE_SERVICE_PROTOCOL,
  USAGE_PROCESS_IDLE_MS,
  USAGE_PROCESS_START_MS,
  USAGE_PROCESS_STOP_MS,
  type UsageBootstrap,
  type UsageDesktopMessage,
  type UsageProcessMessage,
  type UsageServiceEndpoint
} from './usage-service-protocol'

const DISCONNECTED = 'Usage disconnected. Try refreshing the usage view.'

type UsageProcessConnection = UsageServiceEndpoint & {
  readonly retiring: boolean
  exited: Promise<void>
}

function spawnUsageProcess(
  bootstrap: UsageBootstrap,
  store: Pick<Store, 'getRepos' | 'getAllWorktreeMeta'>
): UsageProcessConnection {
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    USAGE_SERVICE_ENTRY_FILENAME
  )
  const child = utilityProcess.fork(entry, [], {
    serviceName: USAGE_UTILITY_PROCESS_NAME,
    stdio: ['ignore', 'ignore', 'pipe']
  })
  const { port1: port, port2 } = new MessageChannelMain()
  const send = (message: UsageDesktopMessage): void => port.postMessage(message)
  const ready = Promise.withResolvers<void>()
  const exited = Promise.withResolvers<void>()
  const pending = new Map<number, Pick<PromiseWithResolvers<unknown>, 'resolve' | 'reject'>>()
  let nextId = 0
  let retiring = false
  let expected = false
  let stopTimer: NodeJS.Timeout | undefined
  let pid = child.pid

  function rejectPending(error: Error): void {
    ready.reject(error)
    for (const call of pending.values()) {
      call.reject(error)
    }
    pending.clear()
  }

  function retire(error: Error, planned = false, requestStop = true): void {
    if (retiring) {
      return
    }
    retiring = true
    expected = planned
    clearTimeout(startTimer)
    rejectPending(error)
    stopTimer = setTimeout(() => child.kill(), USAGE_PROCESS_STOP_MS + 1_000)
    stopTimer.unref()
    if (requestStop) {
      try {
        send({ type: 'stop' })
      } catch {
        child.kill()
      }
    }
  }

  const startTimer = setTimeout(() => {
    retire(new Error('Usage did not start. Try refreshing the usage view.'))
    child.kill()
  }, USAGE_PROCESS_START_MS)
  startTimer.unref()
  child.once('spawn', () => {
    pid = child.pid
  })
  child.on('error', () => retire(new Error(DISCONNECTED)))
  child.stderr?.on('data', (chunk: Buffer) =>
    console.warn(`[usage] ${chunk.toString().slice(0, 16_384)}`)
  )
  child.once('exit', (code) => {
    clearTimeout(startTimer)
    clearTimeout(stopTimer)
    retiring = true
    port.close()
    rejectPending(new Error(DISCONNECTED))
    exited.resolve()
    recordDurableCrashBreadcrumb('usage_process_exited', {
      pid: pid ?? null,
      exitCode: code,
      expected
    })
  })
  port.on('close', () => retire(new Error(DISCONNECTED), false, false))
  // SAFETY: Only the utility entry launched with this private port can send these messages.
  port.on('message', ({ data }: { data: UsageProcessMessage }) => {
    if (retiring) {
      return
    }
    switch (data.type) {
      case 'ready':
        if (data.protocol !== USAGE_SERVICE_PROTOCOL) {
          retire(new Error('Usage service version does not match Quirky.'))
          return
        }
        clearTimeout(startTimer)
        ready.resolve()
        break
      case 'startupFailed':
        retire(new Error(data.error))
        break
      case 'readCatalog':
      case 'readProfileDirs':
        try {
          if (data.type === 'readCatalog') {
            send({
              type: 'catalog',
              id: data.id,
              catalog: {
                repos: store.getRepos(),
                worktreeMeta: store.getAllWorktreeMeta()
              }
            })
          } else {
            send({ type: 'profileDirs', id: data.id, dirs: claudeProfileTranscriptDirs() })
          }
        } catch (error) {
          send({
            type: 'failure',
            id: data.id,
            error: error instanceof Error ? error.message : String(error)
          })
        }
        break
      case 'result':
      case 'failure': {
        const call = pending.get(data.id)
        pending.delete(data.id)
        if (data.type === 'result') {
          call?.resolve(data.value)
        } else {
          call?.reject(new Error(data.error))
        }
        break
      }
    }
  })
  port.start()
  try {
    child.postMessage(bootstrap, [port2])
  } catch (error) {
    port2.close()
    retire(error instanceof Error ? error : new Error(String(error)))
    child.kill()
  }

  return {
    get retiring() {
      return retiring
    },
    exited: exited.promise,
    async call(method: string, params: unknown): Promise<unknown> {
      await ready.promise
      if (retiring) {
        throw new Error(DISCONNECTED)
      }
      const id = nextId++
      const call = Promise.withResolvers<unknown>()
      pending.set(id, call)
      try {
        send({ type: 'call', id, method, params })
        return await call.promise
      } finally {
        pending.delete(id)
      }
    },
    stop() {
      retire(new Error(DISCONNECTED), true)
      return exited.promise
    }
  }
}

export function superviseUsageProcess(
  bootstrap: UsageBootstrap,
  store: Pick<Store, 'getRepos' | 'getAllWorktreeMeta'>
): UsageServiceEndpoint {
  let current: UsageProcessConnection | undefined
  let activeCalls = 0
  let idleTimer: NodeJS.Timeout | undefined
  let stopped = false

  return {
    async call(method, params) {
      clearTimeout(idleTimer)
      activeCalls++
      try {
        while (!stopped && current?.retiring) {
          await current.exited
        }
        if (stopped) {
          throw new Error('Usage service is stopping.')
        }
        if (!current) {
          const started = spawnUsageProcess(bootstrap, store)
          current = started
          void started.exited.then(() => {
            if (current === started) {
              clearTimeout(idleTimer)
              current = undefined
            }
          })
        }
        return await current.call(method, params)
      } finally {
        activeCalls--
        if (activeCalls === 0 && current && !current.retiring && !stopped) {
          idleTimer = setTimeout(() => {
            void current?.stop()
          }, USAGE_PROCESS_IDLE_MS)
          idleTimer.unref()
        }
      }
    },
    async stop() {
      stopped = true
      clearTimeout(idleTimer)
      await current?.stop()
    }
  }
}
