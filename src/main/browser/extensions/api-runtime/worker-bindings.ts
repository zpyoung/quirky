import { createWorkerEventBindings } from './worker-event-bindings'
import { WORKER_EVENT_PROOF_PREFIX } from './worker-protocol'
import { WEB_REQUEST_EVENTS, type ExtensionWebRequestEvent } from './web-request-filter'

type WorkerBoot = {
  endpoint: string
  token: string
  storage: boolean
  contextMenus?: boolean
  action?: boolean
  webRequest?: boolean
  requestEventNames: readonly ExtensionWebRequestEvent[]
  proofPrefix: string
}

// Serialized into a standalone classic script or module. No imports or free variables.
function installWorkerBindings(
  {
    endpoint,
    token,
    storage,
    contextMenus,
    action,
    proofPrefix,
    webRequest,
    requestEventNames
  }: WorkerBoot,
  bindEvents: typeof createWorkerEventBindings
): void {
  type ApiObject = Record<string, unknown>
  const object = (value: unknown): value is ApiObject => typeof value === 'object' && value !== null
  const callable = (value: unknown): value is (...args: unknown[]) => unknown =>
    typeof value === 'function'
  const chrome: unknown = Reflect.get(globalThis, 'chrome')
  if (!object(chrome) || !object(chrome.runtime)) {
    return
  }
  const runtime = chrome.runtime
  const post = globalThis.fetch.bind(globalThis)
  const stringify = JSON.stringify.bind(JSON)
  const descriptor = Object.getOwnPropertyDescriptor.bind(Object)
  const define = Object.defineProperty.bind(Object)
  let menuCalls = Promise.resolve<unknown>(undefined)

  const install = (owner: ApiObject, key: string, value: unknown): void => {
    const existing = descriptor(owner, key)
    if (!existing || existing.configurable) {
      define(owner, key, { configurable: true, writable: true, enumerable: true, value })
    } else if (existing.writable) {
      owner[key] = value
    }
  }
  const namespace = (owner: ApiObject, key: string): ApiObject => {
    const existing = owner[key]
    if (object(existing)) {
      return existing
    }
    const created = {}
    install(owner, key, created)
    return created
  }
  function invoke(method: string, args: unknown[]): Promise<unknown> {
    const body = stringify({ token, method, args })
    if (!method.startsWith('contextMenus.')) {
      return send(body)
    }
    // Chrome orders mutations even if the caller doesn't wait for callbacks.
    const result = menuCalls.then(() => send(body))
    menuCalls = result.catch(() => {})
    return result
  }
  async function send(body: string): Promise<unknown> {
    const response = await post(endpoint, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      // A simple request needs no CORS preflight. Main checks Chromium's initiator, not headers.
      headers: { 'content-type': 'text/plain' },
      body
    })
    if (!response.ok) {
      throw new Error('Extension API request was refused')
    }
    const reply: unknown = await response.json()
    if (!object(reply) || reply.ok !== true) {
      throw new Error(
        object(reply) && typeof reply.error === 'string' ? reply.error : 'Extension API call failed'
      )
    }
    return reply.value
  }
  function withLastError(error: unknown, callback: () => void): void {
    const existing = descriptor(runtime, 'lastError')
    const replaceable = !existing || existing.configurable
    if (replaceable) {
      define(runtime, 'lastError', {
        configurable: true,
        value: { message: error instanceof Error ? error.message : 'Extension API call failed' }
      })
    }
    try {
      callback()
    } finally {
      if (replaceable) {
        if (existing) {
          define(runtime, 'lastError', existing)
        } else {
          delete runtime.lastError
        }
      }
    }
  }
  const method =
    (name: string) =>
    (...args: unknown[]): unknown => {
      while (args.length && args.at(-1) === undefined) {
        args.pop()
      }
      const last = args.at(-1)
      const callback = callable(last) ? last : null
      if (callback) {
        args.pop()
      }
      while (args.length && args.at(-1) === undefined) {
        args.pop()
      }
      // JSON would silently turn a non-trailing callback or undefined into null.
      const result = args.some((arg) => typeof arg === 'function' || arg === undefined)
        ? Promise.reject(new TypeError('Invalid extension API arguments'))
        : invoke(name, args)
      if (!callback) {
        return result
      }
      void result.then(
        (value) => (value === undefined ? callback() : callback(value)),
        (error: unknown) => withLastError(error, callback)
      )
      return undefined
    }
  const queryTabs = method('tabs.query')
  const getTab = method('tabs.get')
  const getCurrentTab = method('tabs.getCurrent')
  const getManagedStorage = storage ? method('storage.managed.get') : null
  const bindEvent = bindEvents(endpoint, token, proofPrefix)
  const onCommand = bindEvent('commands.onCommand')
  const onMenuClicked = contextMenus ? bindEvent('contextMenus.onClicked') : null
  const onActionClicked = action ? bindEvent('action.onClicked') : null
  const onInstalled = bindEvent('runtime.onInstalled')
  const requestEvents = webRequest
    ? requestEventNames.map((name) => [name.slice('webRequest.'.length), bindEvent(name)] as const)
    : []
  const getAllCommands = method('commands.getAll')
  const updateMenu = method('contextMenus.update')
  const removeMenu = method('contextMenus.remove')
  const removeAllMenus = method('contextMenus.removeAll')
  let nextMenuId = 0
  function createMenu(properties: unknown, callback?: unknown): unknown {
    if (
      !object(properties) ||
      Array.isArray(properties) ||
      'onclick' in properties ||
      (callback !== undefined && !callable(callback))
    ) {
      throw new TypeError('Invalid context menu arguments; use contextMenus.onClicked in a worker')
    }
    nextMenuId ||= crypto.getRandomValues(new Uint32Array(1))[0] >>> 1
    const id = properties.id ?? ++nextMenuId
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) {
      throw new TypeError('Invalid context menu id')
    }
    void invoke('contextMenus.create', [{ ...properties, id }]).then(
      () => {
        if (callable(callback)) {
          callback()
        }
      },
      (error: unknown) => {
        if (callable(callback)) {
          withLastError(error, callback)
        } else {
          console.error('chrome.contextMenus.create:', error)
        }
      }
    )
    return id
  }
  function expose(root: ApiObject): void {
    const tabs = namespace(root, 'tabs')
    install(tabs, 'query', queryTabs)
    install(tabs, 'get', getTab)
    install(tabs, 'getCurrent', getCurrentTab)
    if (getManagedStorage) {
      const managed = namespace(namespace(root, 'storage'), 'managed')
      install(managed, 'get', getManagedStorage)
    }
    install(namespace(root, 'runtime'), 'onInstalled', onInstalled)
    const commands = namespace(root, 'commands')
    install(commands, 'getAll', getAllCommands)
    install(commands, 'onCommand', onCommand)
    if (onMenuClicked) {
      const menus = namespace(root, 'contextMenus')
      install(menus, 'create', createMenu)
      install(menus, 'update', updateMenu)
      install(menus, 'remove', removeMenu)
      install(menus, 'removeAll', removeAllMenus)
      install(menus, 'onClicked', onMenuClicked)
      install(menus, 'ACTION_MENU_TOP_LEVEL_LIMIT', 6)
    }
    if (onActionClicked) {
      install(namespace(root, 'action'), 'onClicked', onActionClicked)
    }
    if (webRequest) {
      const requests = namespace(root, 'webRequest')
      for (const [name, event] of requestEvents) {
        install(requests, name, event)
      }
    }
  }
  expose(chrome)
  const browser: unknown = Reflect.get(globalThis, 'browser')
  if (object(browser) && browser !== chrome) {
    // Electron may alias the namespace objects even when the roots differ.
    expose(browser)
  }
}

export function browserExtensionWorkerSource(
  boot: Omit<WorkerBoot, 'proofPrefix' | 'requestEventNames'>
): string {
  return `(${installWorkerBindings.toString()})(${JSON.stringify({
    ...boot,
    proofPrefix: WORKER_EVENT_PROOF_PREFIX,
    requestEventNames: WEB_REQUEST_EVENTS
  })}, (${createWorkerEventBindings.toString()}));\n`
}
