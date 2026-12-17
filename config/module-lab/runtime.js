// Bundled in the same lexical scope as the installed Vite React refresh runtime.
export function startLabRuntime(refresh) {
  refresh.injectIntoGlobalHook(window)
  const providers = new Map()
  const active = new Map()
  const hooks = new Map()
  function signatures(id, keys = []) {
    if (id) {
      hooks.set(id, keys)
    }
    return () => {
      const sign = refresh.createSignatureFunctionForTransform()
      return (...args) => {
        if (args.length > 1) {
          keys.push(args[1])
        }
        return sign(...args)
      }
    }
  }
  let updates = 0
  let request
  function provide(key, get) {
    if (!providers.has(key)) {
      providers.set(key, new Set())
    }
    providers.get(key).add(get)
  }
  function dependency({ key, names }) {
    const candidates = providers.get(key)
    const module =
      active.get(key) ??
      [...(candidates ?? [])]
        .map((read) => read())
        .find((value) => names.every((name) => name === '*' || name in value))
    if (!module) {
      throw new Error(`Unresolved ${key}: ${names.join(', ')}`)
    }
    if (module.__esModule) {
      return module
    }
    const namespace = Object.create(null)
    for (const name of Object.keys(module)) {
      Object.defineProperty(namespace, name, { enumerable: true, get: () => module[name] })
    }
    Object.defineProperty(namespace, '__esModule', { value: true })
    return namespace
  }
  function install(id, imports, factory) {
    if (!request || request.id !== id || request.done) {
      throw new Error(`No active delivery for ${id}`)
    }
    const bindings = new Map(imports.map((edge) => [edge.spec, dependency(edge)]))
    const registrations = []
    const keys = []
    const module = { exports: {} }
    request.proof = factory(
      module,
      module.exports,
      (spec) => {
        if (!bindings.has(spec)) {
          throw new Error(`Undeclared import ${spec} in ${id}`)
        }
        return bindings.get(spec)
      },
      (type, key) => registrations.push([type, `${id} ${key}`]),
      signatures(null, keys)
    )
    if (JSON.stringify(keys) !== JSON.stringify(hooks.get(id) ?? [])) {
      throw new Error(`Hook signature changed: ${id}`)
    }
    if (!registrations.length) {
      throw new Error(`No refresh boundary: ${id}`)
    }
    for (const [type, key] of registrations) {
      refresh.register(type, key)
    }
    const result = refresh.performReactRefresh()
    if (!result || result.staleFamilies.size || !result.updatedFamilies.size) {
      throw new Error(`Not a compatible refresh: ${id}`)
    }
    if (request.detach) {
      active.delete(id)
    } else {
      active.set(id, module.exports)
    }
    updates++
    request.done = true
  }
  globalThis.__moduleLab = {
    provide,
    register: refresh.register,
    signatures,
    install(...args) {
      if (!request) {
        throw new Error('Unexpected module registration')
      }
      try {
        install(...args)
      } catch (cause) {
        request.failure = String(cause)
      }
    },
    stats: () => ({
      active: active.size,
      families: refresh.count(),
      updates,
      scripts: document.querySelectorAll('script[data-lab-patch]').length,
      retained: active.size
    })
  }
  window.moduleLabTransport.listen(async (message) => {
    const script = document.createElement('script')
    script.dataset.labPatch = message.id
    request = { ...message }
    let error
    function failed(event) {
      error = event.error?.stack ?? event.message
    }
    window.addEventListener('error', failed)
    try {
      await new Promise((resolve, reject) => {
        script.onload = resolve
        script.onerror = () => reject(new Error(`Failed to load ${message.url}`))
        script.src = message.url
        document.head.append(script)
      })
      await request.proof
      if (!request.done) {
        throw new Error(request.failure ?? error ?? `Module did not register: ${message.id}`)
      }
    } catch (cause) {
      error = String(cause)
    } finally {
      window.removeEventListener('error', failed)
      script.remove()
      request = undefined
      window.moduleLabTransport.ack(message.ticket, error)
    }
  })
}
