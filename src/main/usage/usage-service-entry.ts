import type { MessagePortMain } from 'electron'
import { join } from 'node:path'
import { z } from 'zod'
import { setAppEnvironment } from '../../shared/app-environment'
import { acquireQuirkydInstanceLock } from '../quirkyd/quirkyd-instance-lock'
import { createUsageService } from './usage-service'
import {
  USAGE_SERVICE_PROTOCOL,
  USAGE_PROCESS_STOP_MS,
  type UsageCatalog,
  type UsageDesktopMessage,
  type UsageProcessMessage
} from './usage-service-protocol'

const bootstrapSchema = z.object({
  protocol: z.literal(USAGE_SERVICE_PROTOCOL),
  userDataPath: z.string().min(1),
  appPath: z.string().min(1),
  version: z.string().min(1),
  isPackaged: z.boolean()
})

const parent:
  | {
      once(
        event: 'message',
        listener: (event: { data: unknown; ports: MessagePortMain[] }) => void
      ): unknown
    }
  | undefined = process.parentPort
if (!parent) {
  throw new Error('Usage service must be started by Quirky.')
}

parent.once('message', ({ data, ports: [port] }) => {
  if (!port) {
    process.exit(1)
  }
  const send = (message: UsageProcessMessage): void => port.postMessage(message)
  try {
    const config = bootstrapSchema.parse(data)
    const onQuit: (() => void)[] = []
    setAppEnvironment({
      getPath(name) {
        if (name !== 'userData') {
          throw new Error(`Usage service does not own the ${name} path.`)
        }
        return config.userDataPath
      },
      getAppPath: () => config.appPath,
      getVersion: () => config.version,
      isPackaged: () => config.isPackaged,
      onWillQuit: (handler) => onQuit.push(handler),
      exit: (code) => process.exit(code),
      getAppMetrics: () => []
    })
    const catalogRequests = new Map<number, PromiseWithResolvers<UsageCatalog>>()
    const profileRequests = new Map<number, PromiseWithResolvers<string[]>>()
    let nextId = 0
    let stopping = false
    const readContext = <T>(
      requests: Map<number, PromiseWithResolvers<T>>,
      type: 'readCatalog' | 'readProfileDirs'
    ): Promise<T> => {
      if (stopping) {
        return Promise.reject(new Error('Usage service is stopping.'))
      }
      const id = nextId++
      const request = Promise.withResolvers<T>()
      requests.set(id, request)
      send({ type, id })
      return request.promise
    }
    const lock = acquireQuirkydInstanceLock(join(config.userDataPath, 'usage-service'))
    const usage = createUsageService(
      async () => {
        const { repos, worktreeMeta } = await readContext(catalogRequests, 'readCatalog')
        return { getRepos: () => repos, getAllWorktreeMeta: () => worktreeMeta }
      },
      config.userDataPath,
      () => readContext(profileRequests, 'readProfileDirs')
    )

    const stop = async (): Promise<void> => {
      if (stopping) {
        return
      }
      stopping = true
      setTimeout(() => process.exit(1), USAGE_PROCESS_STOP_MS).unref()
      const error = new Error('Usage service is stopping.')
      for (const request of catalogRequests.values()) {
        request.reject(error)
      }
      catalogRequests.clear()
      for (const request of profileRequests.values()) {
        request.reject(error)
      }
      profileRequests.clear()
      try {
        await usage.stop()
        for (const handler of onQuit) {
          handler()
        }
        lock.release()
        process.exit(0)
      } catch (cause) {
        console.error('[usage] Shutdown failed:', cause)
        process.exit(1)
      }
    }
    port.on('close', () => void stop())
    // SAFETY: Only desktop main owns the other end of this channel; usage query arguments are checked by the service.
    port.on('message', ({ data: message }: { data: UsageDesktopMessage }) => {
      if (stopping) {
        return
      }
      switch (message.type) {
        case 'stop':
          void stop()
          break
        case 'call':
          void usage.call(message.method, message.params).then(
            (value) => {
              if (!stopping) {
                send({ type: 'result', id: message.id, value })
              }
            },
            (error: unknown) => {
              if (!stopping) {
                send({
                  type: 'failure',
                  id: message.id,
                  error: error instanceof Error ? error.message : String(error)
                })
              }
            }
          )
          break
        case 'catalog':
          catalogRequests.get(message.id)?.resolve(message.catalog)
          catalogRequests.delete(message.id)
          break
        case 'profileDirs':
          profileRequests.get(message.id)?.resolve(message.dirs)
          profileRequests.delete(message.id)
          break
        case 'failure': {
          const request = catalogRequests.get(message.id) ?? profileRequests.get(message.id)
          request?.reject(new Error(message.error))
          catalogRequests.delete(message.id)
          profileRequests.delete(message.id)
          break
        }
      }
    })
    port.start()
    send({ type: 'ready', protocol: USAGE_SERVICE_PROTOCOL })
  } catch (error) {
    send({ type: 'startupFailed', error: 'Usage could not start. Try refreshing the usage view.' })
    console.error('[usage] Startup failed:', error)
    process.exit(1)
  }
})
