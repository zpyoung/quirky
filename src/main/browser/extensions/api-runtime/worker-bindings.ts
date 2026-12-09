type WorkerBoot = { endpoint: string; token: string; storage: boolean }

// Serialized into a standalone classic script or module. No imports or free variables.
function installWorkerBindings({ endpoint, token, storage }: WorkerBoot): void {
  type ApiObject = Record<string, unknown>
  const object = (value: unknown): value is ApiObject => typeof value === 'object' && value !== null
  const globals: { chrome?: unknown; browser?: unknown } = globalThis
  const chrome = globals.chrome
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
  async function invoke(method: string, args: unknown[]): Promise<unknown> {
    // Serialization precedes the first await: defaults are snapshotted even for callback calls.
    const body = stringify({ token, method, args })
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
    (name: string, allowCallback: boolean) =>
    (...args: unknown[]): unknown => {
      const last = args.at(-1)
      const callback = allowCallback && typeof last === 'function' ? last : null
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
  function expose(root: ApiObject, allowCallback: boolean): void {
    const tabs = namespace(root, 'tabs')
    install(tabs, 'query', method('tabs.query', allowCallback))
    install(tabs, 'get', method('tabs.get', allowCallback))
    install(tabs, 'getCurrent', method('tabs.getCurrent', allowCallback))
    if (storage) {
      const managed = namespace(namespace(root, 'storage'), 'managed')
      install(managed, 'get', method('storage.managed.get', allowCallback))
    }
  }
  expose(chrome, true)
  if (object(globals.browser) && globals.browser !== chrome) {
    expose(globals.browser, false)
  }
}

export function browserExtensionWorkerSource(boot: WorkerBoot): string {
  return `(${installWorkerBindings.toString()})(${JSON.stringify(boot)});\n`
}
