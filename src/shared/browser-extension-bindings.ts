export type ExtensionWorkerBoot = {
  endpoint: string
  token: string
  storage: boolean
  cookies?: boolean
  contextMenus?: boolean
  notifications?: boolean
  action?: boolean
  sidePanel?: boolean
  proofPrefix?: string
  management?: boolean
  webNavigation?: boolean
  webRequest?: boolean
  dnr?: boolean
}
type DocumentBoot = { origin: string; capability: string }

type ApiObject = Record<string, unknown>
export type ExtensionWorkerBindingContext = {
  boot: ExtensionWorkerBoot
  roots: readonly ApiObject[]
  object: (value: unknown) => value is ApiObject
  callable: (value: unknown) => value is (...args: unknown[]) => unknown
  namespace: (owner: ApiObject, key: string) => ApiObject
  install: (owner: ApiObject, key: string, value: unknown) => void
  method: (name: string, readGesture?: () => string | undefined) => (...args: unknown[]) => unknown
  invoke: (name: string, args: unknown[]) => Promise<unknown>
  withLastError: (error: unknown, callback: () => void) => void
}

// Serialized for the worker and for an admitted document's main world. No free variables.
export function installExtensionBindings(
  boot: ExtensionWorkerBoot | DocumentBoot,
  addWorkerNamespaces?: (
    context: ExtensionWorkerBindingContext
  ) => (() => Promise<void>) | undefined
): void {
  const object = (value: unknown): value is ApiObject => typeof value === 'object' && value !== null
  const callable = (value: unknown): value is (...args: unknown[]) => unknown =>
    typeof value === 'function'
  const chrome: unknown = Reflect.get(globalThis, 'chrome')
  if (!object(chrome) || !object(chrome.runtime)) {
    return
  }
  const runtime = chrome.runtime
  const documentCall: unknown = 'origin' in boot ? Reflect.get(globalThis, boot.capability) : null
  if (
    'origin' in boot &&
    (Reflect.get(globalThis, 'origin') !== boot.origin ||
      `chrome-extension://${runtime.id}` !== boot.origin ||
      !callable(documentCall))
  ) {
    return
  }
  const post = globalThis.fetch.bind(globalThis)
  const stringify = JSON.stringify.bind(JSON)
  const descriptor = Object.getOwnPropertyDescriptor.bind(Object)
  const define = Object.defineProperty.bind(Object)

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
  let workerEventsReady: (() => Promise<void>) | undefined
  async function invoke(method: string, args: unknown[], gesture?: string): Promise<unknown> {
    let reply: unknown
    if ('origin' in boot) {
      if (!callable(documentCall)) {
        throw new Error('Extension action capability is unavailable')
      }
      reply = await documentCall(method, args)
    } else {
      // Serialization precedes the first await: defaults are snapshotted even for callback calls.
      const body = stringify({ token: boot.token, method, args, gesture })
      if (workerEventsReady) {
        await workerEventsReady()
      }
      const response = await post(boot.endpoint, {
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
      reply = await response.json()
    }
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
    (name: string, readGesture?: () => string | undefined) =>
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
      if (
        args.length > 1 &&
        args[0] === undefined &&
        (name === 'tabs.reload' || name === 'tabs.update')
      ) {
        args[0] = null
      }
      // JSON would silently turn a non-trailing callback or undefined into null.
      const result = args.some((arg) => typeof arg === 'function' || arg === undefined)
        ? Promise.reject(new TypeError('Invalid extension API arguments'))
        : invoke(name, args, readGesture?.())
      if (!callback) {
        return result
      }
      void result.then(
        (value) => (value === undefined ? callback() : callback(value)),
        (error: unknown) => withLastError(error, callback)
      )
      return undefined
    }
  function expose(root: ApiObject): void {
    const action = namespace(root, 'action')
    for (const key of [
      'getTitle',
      'setTitle',
      'getPopup',
      'setPopup',
      'openPopup',
      'enable',
      'disable',
      'isEnabled'
    ]) {
      install(action, key, method(`action.${key}`))
    }
    if (!('origin' in boot)) {
      const tabs = namespace(root, 'tabs')
      install(tabs, 'query', method('tabs.query'))
      install(tabs, 'get', method('tabs.get'))
      install(tabs, 'getCurrent', method('tabs.getCurrent'))
      if (boot.storage) {
        const managed = namespace(namespace(root, 'storage'), 'managed')
        install(managed, 'get', method('storage.managed.get'))
      }
      if (boot.cookies) {
        const cookies = namespace(root, 'cookies')
        for (const key of ['get', 'getAll', 'set', 'remove', 'getAllCookieStores']) {
          install(cookies, key, method(`cookies.${key}`))
        }
      }
    }
  }
  expose(chrome)
  const browser: unknown = Reflect.get(globalThis, 'browser')
  if (object(browser) && browser !== chrome) {
    // Electron may alias the namespace objects even when the roots differ.
    expose(browser)
  }
  if (addWorkerNamespaces && !('origin' in boot)) {
    workerEventsReady = addWorkerNamespaces({
      boot,
      roots: object(browser) && browser !== chrome ? [chrome, browser] : [chrome],
      object,
      callable,
      namespace,
      install,
      method,
      invoke,
      withLastError
    })
  }
}
