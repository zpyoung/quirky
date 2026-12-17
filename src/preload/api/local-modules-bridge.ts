import { ipcRenderer, type IpcRendererEvent } from 'electron'
import { LocalModuleAckSchema } from '../../shared/local-modules/artifacts'
import {
  LOCAL_MODULES_CHANNELS as channels,
  LOCAL_MODULES_STOCK_ENTRY_ARGUMENT,
  LocalModuleCommandSchema,
  type LocalModulesApi
} from '../../shared/local-modules/control'
import {
  LOCAL_MODULE_TRANSITION_CHANNELS as transitionChannels,
  LocalModuleTransitionRequestSchema,
  LocalModuleTransitionResponseSchema,
  type LocalModuleTransitionApi
} from '../../shared/local-modules/transition'

export type DesktopLocalModulesApi = Partial<LocalModulesApi> & {
  transition: LocalModuleTransitionApi
}

type SnapshotApi = Pick<LocalModulesApi, 'snapshot' | 'onSnapshot' | 'acknowledge'>
type NotificationChannel = typeof channels.snapshotChanged | typeof transitionChannels.request

function subscribe<T>(channel: NotificationChannel, callback: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const command: LocalModulesApi['command'] = async (request) =>
  ipcRenderer.invoke(channels.command, LocalModuleCommandSchema.parse(request))

const snapshotApi: SnapshotApi = {
  snapshot: () => ipcRenderer.invoke(channels.snapshot),
  onSnapshot: (listener) => subscribe(channels.snapshotChanged, listener),
  acknowledge: (ack) => ipcRenderer.send(channels.acknowledge, LocalModuleAckSchema.parse(ack))
}

const transition: LocalModuleTransitionApi = {
  onRequest: (listener) =>
    subscribe<unknown>(transitionChannels.request, (payload) => {
      const request = LocalModuleTransitionRequestSchema.safeParse(payload)
      if (request.success) {
        listener(request.data)
      }
    }),
  respond: (response) =>
    ipcRenderer.send(
      transitionChannels.response,
      LocalModuleTransitionResponseSchema.parse(response)
    )
}

export function createLocalModulesBridge(
  frame: { isMainFrame: boolean; contextIsolated: boolean; argv: readonly string[] },
  href: string | undefined
): DesktopLocalModulesApi | undefined {
  if (!frame.isMainFrame || !frame.contextIsolated || !href) {
    return undefined
  }
  // Main stamps desktop windows only and independently verifies each IPC sender.
  const argument = frame.argv.find((arg) => arg.startsWith(LOCAL_MODULES_STOCK_ENTRY_ARGUMENT))
  if (!argument) {
    return undefined
  }

  let stock: URL
  let current: URL
  try {
    stock = new URL(argument.slice(LOCAL_MODULES_STOCK_ENTRY_ARGUMENT.length))
    current = new URL(href)
  } catch {
    return undefined
  }
  if (stock.protocol !== 'file:' || stock.host || current.protocol !== 'file:' || current.host) {
    return undefined
  }

  const basenameStart = stock.pathname.lastIndexOf('/') + 1
  const basename = stock.pathname.slice(basenameStart)
  if (basename !== 'index.html' && basename !== 'popout.html' && basename !== 'space.html') {
    return undefined
  }
  const local = current.pathname === `${stock.pathname.slice(0, basenameStart)}local-${basename}`
  if (!local && current.pathname !== stock.pathname) {
    return undefined
  }

  const api: DesktopLocalModulesApi = { transition }
  if (basename === 'index.html') {
    api.command = command
  }
  if (local) {
    Object.assign(api, snapshotApi)
  }
  return api
}
