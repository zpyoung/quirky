import { navigationEvents } from './web-navigation'

type WorkerBoot = {
  endpoint: string
  token: string
  storage: boolean
  management: boolean
  navigation: readonly string[]
}

// Serialized into a standalone classic script or module. No imports or free variables.
function installWorkerBindings({
  endpoint,
  token,
  storage,
  management,
  navigation
}: WorkerBoot): void {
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
  async function send(method: string, args: unknown[], signal?: AbortSignal): Promise<Response> {
    // Serialization precedes the first await: defaults are snapshotted even for callback calls.
    const body = stringify({ token, method, args })
    if (method !== 'webNavigation.events' && connection) {
      await connection.ready
    }
    const response = await post(endpoint, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      // A simple request needs no CORS preflight. Main checks Chromium's initiator, not headers.
      headers: { 'content-type': 'text/plain' },
      body,
      signal
    })
    if (!response.ok) {
      throw new Error('Extension API request was refused')
    }
    return response
  }
  async function invoke(method: string, args: unknown[]): Promise<unknown> {
    const response = await send(method, args)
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
      if (
        args.length === 2 &&
        args[0] === undefined &&
        (name === 'tabs.reload' || name === 'tabs.update')
      ) {
        args[0] = null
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
  function urlFilter(filter: unknown): (details: ApiObject) => boolean {
    if (filter === undefined) {
      return () => true
    }
    if (!object(filter) || !Array.isArray(filter.url)) {
      throw new TypeError('Invalid webNavigation filter')
    }
    const filters = filter.url.map((entry: unknown) => {
      if (!object(entry)) {
        throw new TypeError('Invalid webNavigation URL filter')
      }
      return Object.entries(entry).map(([key, value]): ((url: URL) => boolean) => {
        if (key === 'schemes' && Array.isArray(value)) {
          const schemes = new Set(value)
          return (url) => schemes.has(url.protocol.slice(0, -1))
        }
        if (key === 'ports' && Array.isArray(value)) {
          return (url) => {
            const port = url.port
              ? Number(url.port)
              : url.protocol === 'https:'
                ? 443
                : url.protocol === 'http:'
                  ? 80
                  : -1
            return value.some(
              (range: unknown) =>
                range === port ||
                (Array.isArray(range) &&
                  typeof range[0] === 'number' &&
                  typeof range[1] === 'number' &&
                  range[0] <= port &&
                  range[1] >= port)
            )
          }
        }
        if (typeof value !== 'string') {
          throw new TypeError('Invalid webNavigation URL filter')
        }
        if (key === 'urlMatches' || key === 'originAndPathMatches') {
          const regex = new RegExp(value)
          return (url) =>
            regex.test(
              key === 'urlMatches' ? url.href : `${url.protocol}//${url.host}${url.pathname}`
            )
        }
        const match = /^(host|path|query|url)(Contains|Equals|Prefix|Suffix)$/.exec(key)
        if (!match) {
          throw new TypeError('Invalid webNavigation URL filter')
        }
        const [, field, operator] = match
        return (url) => {
          const text =
            field === 'host'
              ? url.hostname
              : field === 'path'
                ? url.pathname
                : field === 'query'
                  ? url.search.slice(1)
                  : url.href
          switch (operator) {
            case 'Contains':
              return (field === 'host' ? `.${text}` : text).includes(value)
            case 'Equals':
              return text === value
            case 'Prefix':
              return text.startsWith(value)
            default:
              return text.endsWith(value)
          }
        }
      })
    })
    return (details) => {
      if (typeof details.url !== 'string') {
        return false
      }
      const url = new URL(details.url)
      url.hash = ''
      return filters.length === 0 || filters.some((group) => group.every((matches) => matches(url)))
    }
  }

  type Listener = (...args: unknown[]) => unknown
  const listeners = new Map<string, Map<Listener, (details: ApiObject) => boolean>>()
  const eventBindings = new Map<string, ApiObject>()
  let connection: { controller: AbortController; ready: Promise<void> } | undefined
  let listenerCount = 0

  async function readEvents(controller: AbortController, ready: () => void): Promise<void> {
    const response = await send('webNavigation.events', [], controller.signal)
    ready()
    if (!response.body) {
      return
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let pending = ''
    try {
      while (!controller.signal.aborted) {
        const { value, done } = await reader.read()
        if (done || controller.signal.aborted) {
          return
        }
        pending += decoder.decode(value, { stream: true })
        let end: number
        while ((end = pending.indexOf('\n')) !== -1) {
          const line = pending.slice(0, end)
          pending = pending.slice(end + 1)
          if (line) {
            const event: unknown = JSON.parse(line)
            if (object(event) && typeof event.name === 'string' && object(event.details)) {
              const subscribers = listeners.get(event.name)
              if (subscribers) {
                // Listeners added during delivery start on the next event.
                const delivery = [...subscribers]
                for (const [listener, matches] of delivery) {
                  if (subscribers.has(listener) && matches(event.details)) {
                    try {
                      listener(event.details)
                    } catch (error) {
                      console.error(error)
                    }
                  }
                }
              }
            }
          }
        }
      }
    } finally {
      reader.releaseLock()
    }
  }

  for (const name of navigation) {
    const subscribers = new Map<Listener, (details: ApiObject) => boolean>()
    listeners.set(name, subscribers)
    eventBindings.set(name, {
      addListener(listener: unknown, filter?: unknown) {
        if (!callable(listener)) {
          throw new TypeError('Expected a webNavigation listener')
        }
        if (subscribers.has(listener)) {
          return
        }
        subscribers.set(listener, urlFilter(filter))
        listenerCount++
        if (!connection) {
          const controller = new AbortController()
          const { promise: ready, resolve } = Promise.withResolvers<void>()
          connection = { controller, ready }
          void readEvents(controller, resolve)
            .catch((error: unknown) => {
              if (!controller.signal.aborted) {
                console.error(error)
              }
            })
            .finally(() => {
              resolve()
              if (connection?.controller === controller) {
                connection = undefined
              }
            })
        }
      },
      removeListener(listener: unknown) {
        if (callable(listener) && subscribers.delete(listener) && --listenerCount === 0) {
          connection?.controller.abort()
          connection = undefined
        }
      },
      hasListener(listener: unknown) {
        return callable(listener) && subscribers.has(listener)
      },
      hasListeners() {
        return subscribers.size !== 0
      }
    })
  }

  const tabBindings = [
    'query',
    'get',
    'getCurrent',
    'update',
    'reload',
    'goBack',
    'goForward',
    'detectLanguage',
    'create',
    'duplicate',
    'remove'
  ].map((key) => ({ key, value: method(`tabs.${key}`) }))
  const getManagedStorage = storage ? method('storage.managed.get') : null
  function expose(root: ApiObject): void {
    const tabs = namespace(root, 'tabs')
    for (const { key, value } of tabBindings) {
      install(tabs, key, value)
    }
    const extensionManagement = namespace(root, 'management')
    install(extensionManagement, 'getSelf', method('management.getSelf'))
    // Only the native browser UI may remove a Quirky-installed extension.
    install(extensionManagement, 'uninstallSelf', method('management.uninstallSelf'))
    if (management) {
      for (const key of ['get', 'getAll', 'setEnabled']) {
        install(extensionManagement, key, method(`management.${key}`))
      }
    }
    if (navigation.length !== 0) {
      const webNavigation = namespace(root, 'webNavigation')
      install(webNavigation, 'getFrame', method('webNavigation.getFrame'))
      install(webNavigation, 'getAllFrames', method('webNavigation.getAllFrames'))
      for (const [name, event] of eventBindings) {
        install(webNavigation, name, event)
      }
    }
    if (getManagedStorage) {
      const managed = namespace(namespace(root, 'storage'), 'managed')
      install(managed, 'get', getManagedStorage)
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
  boot: Omit<WorkerBoot, 'navigation'> & { webNavigation: boolean }
): string {
  const { webNavigation, ...credentials } = boot
  return `(${installWorkerBindings.toString()})(${JSON.stringify({
    ...credentials,
    navigation: webNavigation ? navigationEvents : []
  })});\n`
}
