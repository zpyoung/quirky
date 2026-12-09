type WorkerBoot = { endpoint: string; token: string; storage: boolean; dnr?: boolean }

// Serialized into a standalone classic script or module. No imports or free variables.
function installWorkerBindings({ endpoint, token, storage, dnr }: WorkerBoot): void {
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
  function expose(root: ApiObject): void {
    const tabs = namespace(root, 'tabs')
    install(tabs, 'query', queryTabs)
    install(tabs, 'get', getTab)
    install(tabs, 'getCurrent', getCurrentTab)
    if (getManagedStorage) {
      const managed = namespace(namespace(root, 'storage'), 'managed')
      install(managed, 'get', getManagedStorage)
    }
    if (dnr) {
      const rules = namespace(root, 'declarativeNetRequest')
      for (const name of [
        'isRegexSupported',
        'getDynamicRules',
        'updateDynamicRules',
        'getSessionRules',
        'updateSessionRules',
        'getEnabledRulesets',
        'updateEnabledRulesets',
        'getDisabledRuleIds',
        'updateStaticRules',
        'getAvailableStaticRuleCount',
        'getMatchedRules'
      ]) {
        install(rules, name, method(`declarativeNetRequest.${name}`))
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

export function browserExtensionWorkerSource(boot: WorkerBoot): string {
  return `(${installWorkerBindings.toString()})(${JSON.stringify(boot)});\n`
}
