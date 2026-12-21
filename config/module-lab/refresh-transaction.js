import { moduleFailure } from './module-registry.js'

const memo = Symbol.for('react.memo')
const forwardRef = Symbol.for('react.forward_ref')
const lazy = Symbol.for('react.lazy')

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
    return { shape: [typeof type], structure: [typeof type], unsafe: true, component: false }
  }
  const signature = signatures(type)
  const [key, unsafe] = hookKey(type, signatures)
  if (type.prototype?.isReactComponent) {
    return { shape: ['class', key], structure: ['class'], unsafe: true, component: false }
  }
  if (type.$$typeof === lazy) {
    // react keeps the resolved component of a lazy family, so a re-created wrapper stays compatible
    return { shape: ['lazy', key], structure: ['lazy'], unsafe, component: false }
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
      structure: [String(type.$$typeof), type.compare === null, nested.structure],
      unsafe: unsafe || nested.unsafe,
      component: nested.component
    }
  }
  return {
    shape: [typeof type, signature !== undefined, key],
    structure: [typeof type],
    unsafe: unsafe || typeof type !== 'function',
    component: typeof type === 'function'
  }
}

function collect(module, lookup) {
  const types = new Map()
  for (const [key, type] of module.families) {
    const { shape, structure, unsafe, component } = typeShape(type, lookup)
    types.set(key, {
      type,
      shape: JSON.stringify(shape),
      structure: JSON.stringify(structure),
      unsafe,
      component
    })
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

function typeChain(type, visit) {
  if (!isType(type)) {
    return
  }
  visit(type)
  if (type.$$typeof === memo) {
    typeChain(type.type, visit)
  } else if (type.$$typeof === forwardRef) {
    typeChain(type.render, visit)
  }
}

function remountCandidates(previous, next) {
  const candidates = new Map()
  for (const [key, before] of previous.types) {
    const after = next.types.get(key)
    if (
      after &&
      after.type !== before.type &&
      (after.unsafe || before.unsafe || after.shape !== before.shape) &&
      after.component &&
      before.component &&
      after.structure === before.structure
    ) {
      candidates.set(key, { previous: before.type, next: after.type })
    }
  }
  return candidates
}

const maxFibers = 500_000
const maxScrollCandidates = 500

function stableSelector(element) {
  const quote = (value) => `"${value.replace(/[\\"]/g, '\\$&')}"`
  const testId = element.getAttribute?.('data-testid')
  if (typeof testId === 'string' && testId) {
    return `[data-testid=${quote(testId)}]`
  }
  return typeof element.id === 'string' && element.id ? `[id=${quote(element.id)}]` : undefined
}

function hostRoots(fiber, roots) {
  const stack = fiber.child ? [fiber.child] : []
  while (stack.length) {
    const node = stack.pop()
    if (node.sibling) {
      stack.push(node.sibling)
    }
    if (node.stateNode?.nodeType === 1) {
      roots.add(node.stateNode)
    } else if (node.child) {
      stack.push(node.child)
    }
  }
}

function mountedInstances(roots, types) {
  let count = 0
  const hosts = new Set()
  let visited = 0
  for (const root of roots) {
    const stack = root.current ? [root.current] : []
    while (stack.length && visited < maxFibers) {
      const fiber = stack.pop()
      visited++
      if (fiber.sibling) {
        stack.push(fiber.sibling)
      }
      if (fiber.child) {
        stack.push(fiber.child)
      }
      if (types.has(fiber.type)) {
        count++
        hostRoots(fiber, hosts)
      }
    }
  }
  return { count, hosts }
}

function recordInterface(document, hosts) {
  const scrolls = new Map()
  const note = (element) => {
    if (element.scrollTop > 0) {
      const selector = stableSelector(element)
      if (selector) {
        scrolls.set(selector, element.scrollTop)
      }
    }
  }
  const chain = (element) => {
    for (let node = element; node; node = node.parentElement) {
      note(node)
    }
  }
  let focus
  const active = document?.activeElement
  if (active && [...hosts].some((host) => host.contains?.(active))) {
    const selector = stableSelector(active)
    if (selector) {
      focus = { selector, start: active.selectionStart, end: active.selectionEnd }
    }
    chain(active)
  }
  for (const host of hosts) {
    chain(host)
    const stable = host.querySelectorAll?.('[id],[data-testid]') ?? []
    for (let index = 0; index < Math.min(stable.length, maxScrollCandidates); index++) {
      note(stable[index])
    }
  }
  return { focus, scrolls }
}

function restoreInterface(document, { focus, scrolls }) {
  let missing = false
  for (const [selector, top] of scrolls) {
    const element = document.querySelector(selector)
    if (element) {
      element.scrollTop = top
    } else {
      missing = true
    }
  }
  if (focus) {
    const element = document.querySelector(focus.selector)
    const active = document.activeElement
    if (!element) {
      missing = true
    } else if (element !== active && (!active || active === document.body)) {
      element.focus({ preventScroll: true })
      if (typeof focus.start === 'number' && typeof focus.end === 'number') {
        try {
          element.setSelectionRange(focus.start, focus.end)
        } catch {
          // not every focusable element supports a text selection
        }
      }
    }
  }
  return missing
}

/**
 * Stages React Refresh updates per revision. A hook-signature change fails the revision unless the
 * module is approved for remount, in which case only the changed component families are reset.
 */
export function createRefreshTransactions(refresh, host) {
  const live = new Map()
  const known = new WeakMap()
  const retired = new Set()
  const familyIds = new Set()
  const registeredTypes = new WeakSet()
  const installed = (type) => known.get(type)
  const mountedRoots = new Set()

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

  function signatureFactory(module, signatures, deferred, forced) {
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
              sign(...(forced?.has(type) ? [type, key, true, getHooks] : args))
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
    const forced = new WeakSet()
    const remounts = new Map()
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
          signatures: signatureFactory(module, signatures, deferred, forced)
        }
      },
      validate(id, kind, restoring, exports, definition, approved = false) {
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
                type?.$$typeof !== forwardRef &&
                type?.$$typeof !== lazy)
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
        const candidates = kind === 'component' ? remountCandidates(previous, next) : new Map()
        const hooksChanged = !restoring && previous.hooks !== next.hooks
        if (hooksChanged && (!candidates.size || !approved)) {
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
          if (nextType && approved && candidates.has(key)) {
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
        if (approved && candidates.size) {
          remounts.set(id, candidates)
          for (const { next: type } of candidates.values()) {
            typeChain(type, (member) => forced.add(member))
          }
        }
      },
      /**
       * Counts the live instances that approved remounts will reset and records their focus and
       * scroll position. Returns undefined when nothing remounts; `finish` never throws.
       */
      measureRemount() {
        if (!remounts.size) {
          return
        }
        const types = new Set()
        const families = []
        for (const candidates of remounts.values()) {
          for (const [key, { previous }] of candidates) {
            families.push(key)
            typeChain(previous, (member) => types.add(member))
          }
        }
        let count = 0
        let recorded
        try {
          const found = mountedInstances(trackedRoots(), types)
          count = found.count
          recorded = recordInterface(host?.document, found.hosts)
        } catch {
          // measuring is best effort and must not fail the revision
        }
        return {
          finish() {
            console.info(
              `[local modules] remounted ${count} ${count === 1 ? 'instance' : 'instances'}: ${families.join(', ')}`
            )
            const document = host?.document
            if (!recorded || !document) {
              return
            }
            try {
              if (restoreInterface(document, recorded)) {
                host.requestAnimationFrame?.(() => {
                  try {
                    restoreInterface(document, recorded)
                  } catch {
                    // the replacement did not render a matching element
                  }
                })
              }
            } catch {
              // the replacement did not render a matching element
            }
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
          if (retired.delete(key) || forced.has(type)) {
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

  function trackedRoots() {
    const hook = host?.__REACT_DEVTOOLS_GLOBAL_HOOK__
    const roots = new Set(mountedRoots)
    try {
      for (const id of hook?.renderers?.keys?.() ?? []) {
        for (const root of hook.getFiberRoots?.(id) ?? []) {
          roots.add(root)
        }
      }
    } catch {
      // a devtools hook without root enumeration still has the observed roots
    }
    return roots
  }

  return {
    /** Records mounted React roots so a remount can count and measure its instances. */
    observeRoots() {
      const hook = host?.__REACT_DEVTOOLS_GLOBAL_HOOK__
      const original = hook?.onCommitFiberRoot
      if (!hook || typeof original !== 'function') {
        return
      }
      hook.onCommitFiberRoot = function (id, root, ...rest) {
        if (root?.current?.child) {
          mountedRoots.add(root)
        } else {
          mountedRoots.delete(root)
        }
        return Reflect.apply(original, this, [id, root, ...rest])
      }
    },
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
