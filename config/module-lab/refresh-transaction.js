import { moduleFailure } from './module-registry.js'

const memo = Symbol.for('react.memo')
const forwardRef = Symbol.for('react.forward_ref')

function isType(type) {
  return typeof type === 'function' || (type !== null && typeof type === 'object')
}

function hookKey(type, signatures, seen) {
  const entry = signatures(type)
  if (!entry) {
    return ['', false]
  }
  const { key, reset, getHooks } = entry
  if (!getHooks || reset) {
    return [key, reset]
  }
  seen ??= new Set()
  if (seen.has(type)) {
    return [key, true]
  }
  seen.add(type)
  try {
    let full = key
    for (const hook of getHooks()) {
      if (typeof hook !== 'function') {
        return [full, true]
      }
      if (signatures(hook)) {
        const [nested, unsafe] = hookKey(hook, signatures, seen)
        if (unsafe) {
          return [full, true]
        }
        full += `\n---\n${nested}`
      }
    }
    return [full, false]
  } catch {
    return [key, true]
  } finally {
    seen.delete(type)
  }
}

function typeShape(type, signatures) {
  if (!isType(type)) {
    return { shape: [typeof type], unsafe: true }
  }
  const signature = signatures(type)
  const [key, unsafe] = hookKey(type, signatures)
  if (type.prototype?.isReactComponent) {
    return { shape: ['class', key], unsafe: true }
  }
  if (type.$$typeof === memo || type.$$typeof === forwardRef) {
    const nested = typeShape(type.$$typeof === memo ? type.type : type.render, signatures)
    return {
      shape: [
        String(type.$$typeof),
        type.compare === null,
        signature !== undefined,
        key,
        nested.shape
      ],
      unsafe: unsafe || nested.unsafe
    }
  }
  return {
    shape: [typeof type, signature !== undefined, key],
    unsafe: unsafe || typeof type !== 'function'
  }
}

function collect(module, lookup) {
  const types = new Map()
  for (const [key, type] of module.families) {
    const { shape, unsafe } = typeShape(type, lookup)
    types.set(key, { type, shape: JSON.stringify(shape), unsafe })
  }
  return {
    types,
    hooks: JSON.stringify([...module.signatures.keys()].map((type) => hookKey(type, lookup)))
  }
}

function records() {
  return { families: new Map(), signatures: new Map() }
}

function nestedFamilies(type, key, visit) {
  if (type?.$$typeof === memo) {
    const inner = `${key}$type`
    visit(type.type, inner)
    nestedFamilies(type.type, inner, visit)
  } else if (type?.$$typeof === forwardRef) {
    const inner = `${key}$render`
    visit(type.render, inner)
    nestedFamilies(type.render, inner, visit)
  }
}

function detachedComponent() {
  return function DetachedLocalModule() {
    return null
  }
}

export function createRefreshTransactions(refresh) {
  const live = new Map()
  const known = new WeakMap()
  const retired = new Set()
  const familyIds = new Set()
  const registeredTypes = new WeakSet()
  const installed = (type) => known.get(type)

  function remember(type, key) {
    if (!isType(type) || registeredTypes.has(type)) {
      return
    }
    registeredTypes.add(type)
    familyIds.add(key)
    if (type.$$typeof === memo) {
      remember(type.type, `${key}$type`)
    } else if (type.$$typeof === forwardRef) {
      remember(type.render, `${key}$render`)
    }
  }

  function publishFamily(type, key) {
    remember(type, key)
    refresh.register(type, key)
  }

  function current(id) {
    let module = live.get(id)
    if (!module) {
      module = records()
      live.set(id, module)
    }
    return module
  }

  function signatureFactory(module, signatures, deferred) {
    return () => {
      const sign = refresh.createSignatureFunctionForTransform()
      let active = deferred === undefined
      return (...args) => {
        const [type, key, reset = false, getHooks] = args
        if (typeof key === 'string' && isType(type)) {
          if (!signatures.has(type)) {
            const entry = { key, reset, getHooks }
            signatures.set(type, entry)
            module.signatures.set(type, entry)
          }
          if (!active) {
            deferred.push(() => {
              active = true
              sign(...args)
            })
            return type
          }
        }
        return active ? sign(...args) : type
      }
    }
  }

  function begin(ids) {
    const before = new Map()
    const staged = new Map()
    const signatures = new WeakMap()
    const deferred = []
    for (const id of ids) {
      const module = live.get(id)
      if (module) {
        before.set(id, collect(module, installed))
      }
    }
    return {
      capture(id) {
        const module = records()
        staged.set(id, module)
        return {
          register(type, local) {
            if (isType(type)) {
              module.families.set(`${id} ${local}`, type)
            }
          },
          signatures: signatureFactory(module, signatures, deferred)
        }
      },
      validate(id, kind, restoring, exports, definition) {
        const module = staged.get(id)
        const previous = before.get(id)
        const next = collect(module, (type) => signatures.get(type) ?? installed(type))
        if (kind === 'component') {
          if (!next.types.size || definition.stars.length) {
            throw moduleFailure(id, `No React refresh boundary in ${id}; reload required`)
          }
          const types = new Set(module.families.values())
          for (const name of definition.exports ?? Object.keys(exports)) {
            if (name === 'localModuleRequires') {
              continue
            }
            const type = exports[name]
            if (
              !types.has(type) ||
              (typeof type !== 'function' &&
                type?.$$typeof !== memo &&
                type?.$$typeof !== forwardRef)
            ) {
              throw moduleFailure(
                id,
                `Export ${name} in ${id} is not a React refresh family; reload required`
              )
            }
          }
        }
        if (!previous) {
          return
        }
        if (!restoring && previous.hooks !== next.hooks) {
          throw moduleFailure(
            id,
            `Hook signature changed in ${id}; reload required to preserve drafts`
          )
        }
        for (const [key, previousType] of previous.types) {
          const nextType = next.types.get(key)
          if (!nextType && restoring) {
            continue
          }
          if (
            !nextType ||
            (nextType.type !== previousType.type &&
              (nextType.unsafe || previousType.unsafe || nextType.shape !== previousType.shape))
          ) {
            throw moduleFailure(id, `Incompatible React refresh family ${key}; reload required`)
          }
        }
      },
      commit() {
        for (const sign of deferred) {
          sign()
        }
        deferred.length = 0
        let registered = false
        const expectedStale = new Set()
        function retire(_type, key) {
          if (!familyIds.has(key) || retired.has(key)) {
            return
          }
          const neutral = detachedComponent()
          retired.add(key)
          expectedStale.add(neutral)
          publishFamily(neutral, key)
          registered = true
        }
        function revive(type, key) {
          if (retired.delete(key)) {
            expectedStale.add(type)
          }
        }
        for (const [id, previous] of before) {
          const replacement = staged.get(id)
          for (const [key, { type }] of previous.types) {
            if (!replacement?.families.has(key)) {
              retire(type, key)
              nestedFamilies(type, key, retire)
            }
          }
          if (!replacement) {
            live.delete(id)
          }
        }
        for (const [id, module] of staged) {
          live.set(id, module)
          for (const [type, signature] of module.signatures) {
            known.set(type, signature)
          }
          for (const [key, type] of module.families) {
            revive(type, key)
            nestedFamilies(type, key, revive)
            publishFamily(type, key)
            registered = true
          }
        }
        staged.clear()
        before.clear()
        if (registered) {
          for (const family of refresh.performReactRefresh()?.staleFamilies ?? []) {
            if (!expectedStale.has(family.current)) {
              throw new Error('React reported an incompatible refresh after commit')
            }
          }
        }
      }
    }
  }

  return {
    register(type, key, id = key.slice(0, key.lastIndexOf(' '))) {
      if (isType(type)) {
        current(id).families.set(key, type)
        publishFamily(type, key)
      }
    },
    signatures: (id) => signatureFactory(current(id), known),
    begin
  }
}
