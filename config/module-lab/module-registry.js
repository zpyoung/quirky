const empty = Object.freeze(Object.create(null))
const none = Object.freeze([])

export function isFactory(kind) {
  return kind === 'component' || kind === 'helper' || kind === 'stateful'
}

export function moduleFailure(id, message, cause) {
  return Object.assign(new Error(message, { cause }), { moduleId: id })
}

function unavailableInWindow(id, message) {
  return Object.assign(moduleFailure(id, message), { windowOnly: true })
}

function sameEdges(left, right) {
  return (
    left === right ||
    (left?.length === right?.length &&
      left?.every((edge, index) => {
        const other = right[index]
        return (
          edge.spec === other.spec &&
          edge.key === other.key &&
          edge.lazy === other.lazy &&
          edge.reexport === other.reexport &&
          edge.names.length === other.names.length &&
          edge.names.every((name, position) => name === other.names[position])
        )
      }))
  )
}

export function sameArtifact(left, right) {
  return (
    left === right ||
    (left &&
      right &&
      left.digest === right.digest &&
      left.url === right.url &&
      left.styleUrl === right.styleUrl &&
      left.kind === right.kind &&
      left.bindingId === right.bindingId &&
      sameEdges(left.imports, right.imports))
  )
}

export function factoryDefinition(imports, factory, exports, reexports, localBindings) {
  let aliases
  let stars
  for (const entry of reexports ?? none) {
    if (entry.exported === '*') {
      ;(stars ??= []).push(entry.spec)
    } else {
      ;(aliases ??= new Map()).set(entry.exported, entry)
    }
  }
  let locals
  if (localBindings?.length) {
    locals = new Map()
    for (const { exported, local } of localBindings) {
      locals.set(exported, local)
    }
  }
  return {
    imports,
    factory,
    exports: exports && new Set(exports),
    aliases,
    stars: stars ?? none,
    locals
  }
}

function baselineDefinition(cell) {
  if (typeof cell?.baseline === 'function') {
    cell.baseline = factoryDefinition(...cell.baseline())
  }
  return cell?.baseline
}

function indexes(imports) {
  const eager = new Map()
  const lazy = new Map()
  for (const edge of imports) {
    const map = edge.lazy ? lazy : eager
    const previous = map.get(edge.spec)
    map.set(
      edge.spec,
      previous ? { ...edge, names: [...new Set([...previous.names, ...edge.names])] } : edge
    )
  }
  return { eager, lazy }
}

function safeStyleImport({ spec, names }) {
  return names.length === 0 && /\.(?:css|scss|sass|less|styl|stylus|pcss|sss)$/.test(spec)
}

function indexImporter(index, id, key) {
  let parents = index.get(key)
  if (!parents) {
    parents = new Set()
    index.set(key, parents)
  }
  parents.add(id)
}

function indexImporters(index, id, imports) {
  for (const edge of imports) {
    if (!edge.lazy) {
      indexImporter(index, id, edge.key)
    }
  }
}

function indexInstalled(index, id, imports) {
  if (typeof imports === 'string') {
    if (imports) {
      for (const key of imports.split('\0')) {
        indexImporter(index, id, key)
      }
    }
  } else if (imports) {
    indexImporters(index, id, imports)
  }
}

function isLoaded(cell) {
  return cell?.imports !== undefined
}

function sameCauses(before, after) {
  if (before?.size !== after.size) {
    return false
  }
  for (const [id, source] of after) {
    if (!sameArtifact(before.get(id), source)) {
      return false
    }
  }
  return true
}

export function createModuleRegistry(onLazy) {
  const records = new Map()
  const activeLayers = new Set()
  const loaders = new Map()
  const lazyLoaders = new Map()
  const loading = new Map()
  const bootFactories = new Map()
  const bootNatives = new Map()
  let loaderGroups
  let nativeImporters
  let visible

  function record(id) {
    let cell = records.get(id)
    if (!cell) {
      cell = { id }
      records.set(id, cell)
    }
    return cell
  }

  function layer(cell) {
    return visible?.has(cell.id) ? visible.get(cell.id) : cell.layer
  }

  function nativeParents(id) {
    if (!nativeImporters) {
      nativeImporters = new Map()
      for (const [key, cell] of records) {
        indexInstalled(nativeImporters, key, cell.imports)
      }
    }
    return nativeImporters.get(id)
  }

  function nativeProvider(cell, name) {
    const read = cell.members?.get(name)
    if (read) {
      return read()
    }
    const primary = cell.provider?.()
    if (primary && Object.hasOwn(primary, name)) {
      return primary
    }
    for (const get of cell.providers ?? none) {
      const value = get()
      if (value && Object.hasOwn(value, name)) {
        return value
      }
    }
  }

  function baselineEdges(cell) {
    const definition = baselineDefinition(cell)
    return definition && (definition.edges ??= indexes(definition.imports))
  }

  function readExport(cell, name, path) {
    const current = layer(cell)
    const definition = current ? current.definition : baselineDefinition(cell)
    const raw = current ? current.module.exports : nativeProvider(cell, name)
    const declared = definition?.exports
      ? definition.exports.has(name)
      : raw && Object.hasOwn(raw, name)
    const alias = declared ? definition?.aliases?.get(name) : undefined
    const stars = !declared && name !== 'default' && definition?.stars.length
    const eager = alias || stars ? (current?.eager ?? baselineEdges(cell)?.eager) : undefined
    const edge = alias && eager?.get(alias.spec)
    if (declared) {
      if (!edge) {
        return {
          cell,
          local: definition?.locals?.get(name) ?? name,
          raw,
          name,
          initialized: !current || Object.hasOwn(raw, name)
        }
      }
      if (alias.imported === '*') {
        return { cell: record(edge.key), local: '*', namespace: true }
      }
    } else if (!stars) {
      return
    }

    path ??= new Set()
    const visit = `${cell.id}\0${name}`
    if (path.has(visit)) {
      return
    }
    path.add(visit)
    try {
      if (edge) {
        return readExport(record(edge.key), alias.imported, path)
      }
      let resolved
      for (const spec of definition.stars) {
        const edge = eager?.get(spec)
        const result = edge && readExport(record(edge.key), name, path)
        if (
          result === false ||
          (result && resolved && (result.cell !== resolved.cell || result.local !== resolved.local))
        ) {
          return false
        }
        resolved ??= result
      }
      return resolved
    } finally {
      path.delete(visit)
    }
  }

  function collectKeys(cell, result, seen, fromStar = false) {
    if (seen.has(cell)) {
      return
    }
    seen.add(cell)
    const current = layer(cell)
    const definition = current ? current.definition : baselineDefinition(cell)
    function include(key) {
      if (key !== '__esModule' && (!fromStar || key !== 'default')) {
        result.add(key)
      }
    }
    if (current) {
      for (const key of definition?.exports ?? []) {
        include(key)
      }
      for (const key of Object.keys(current.module.exports)) {
        include(key)
      }
    } else {
      for (const key of cell.members?.keys() ?? none) {
        include(key)
      }
      if (cell.provider) {
        for (const key of Object.keys(cell.provider() ?? empty)) {
          include(key)
        }
      }
      for (const get of cell.providers ?? none) {
        for (const key of Object.keys(get() ?? empty)) {
          include(key)
        }
      }
    }
    for (const spec of definition?.stars ?? none) {
      const edge = (current?.eager ?? baselineEdges(cell)?.eager)?.get(spec)
      if (edge) {
        collectKeys(record(edge.key), result, seen, true)
      }
    }
  }

  function namespace(cell) {
    if (cell.namespace) {
      return cell.namespace
    }
    cell.namespace = new Proxy(Object.create(null), {
      get(_target, key) {
        if (key === '__esModule') {
          return true
        }
        if (key === Symbol.toStringTag) {
          return 'Module'
        }
        if (typeof key !== 'string') {
          return
        }
        const binding = readExport(cell, key)
        if (binding?.namespace) {
          return namespace(binding.cell)
        }
        if (binding) {
          if (!binding.initialized) {
            throw new ReferenceError(
              `Cannot access ${binding.name} from ${binding.cell.id} before initialization`
            )
          }
          return binding.raw[binding.name]
        }
      },
      has(_target, key) {
        return (
          key === '__esModule' ||
          key === Symbol.toStringTag ||
          (typeof key === 'string' && Boolean(readExport(cell, key)))
        )
      },
      ownKeys() {
        const keys = new Set()
        collectKeys(cell, keys, new Set())
        return [...keys].filter((name) => readExport(cell, name)).sort()
      },
      getOwnPropertyDescriptor(_target, key) {
        if (typeof key === 'string' && readExport(cell, key)) {
          return { configurable: true, enumerable: true, get: () => cell.namespace[key] }
        }
      },
      set: () => false,
      defineProperty: () => false,
      deleteProperty: () => false,
      preventExtensions: () => false,
      setPrototypeOf: () => false
    })
    return cell.namespace
  }

  function provideMembers(cell, read, names) {
    const members = (cell.members ??= new Map())
    for (const name of names) {
      members.set(name, read)
    }
  }

  function reuseProvider(id, token) {
    const cell = records.get(id)
    const first = cell?.firstProviderToken
    const previous = first?.token === token ? first : cell?.providerTokens?.get(token)
    if (!previous) {
      return false
    }
    if (previous.names) {
      // A different resolution of this selector may have registered the same members.
      provideMembers(cell, previous.read, previous.names)
    }
    return true
  }

  function addProvider(cell, read) {
    if (!cell.provider) {
      cell.provider = read
    } else if (read !== cell.provider && !cell.providers?.includes(read)) {
      ;(cell.providers ??= []).push(read)
    }
  }

  function provide(id, read, names, token) {
    const cell = record(id)
    if (read && names?.length) {
      provideMembers(cell, read, names)
    } else if (read && !names) {
      addProvider(cell, read)
    } else {
      cell.sideEffect = true
    }
    if (token !== undefined) {
      if (!cell.firstProviderToken) {
        cell.firstProviderToken = { token, read, names }
      } else {
        ;(cell.providerTokens ??= new Map()).set(token, { read, names })
      }
    }
  }

  function hasProvider(id) {
    const cell = records.get(id)
    return Boolean(cell?.provider || cell?.members || cell?.sideEffect)
  }

  function hasCompleteProvider(id) {
    return Boolean(records.get(id)?.provider)
  }

  function loadNative(id, fallback) {
    let promise = loading.get(id)
    if (promise) {
      return promise
    }
    const direct = fallback ?? lazyLoaders.get(id)
    const load = direct ?? loaders.get(id)
    if (!load) {
      return
    }
    promise = Promise.resolve()
      .then(load)
      .then((value) => {
        if (direct && !hasCompleteProvider(id)) {
          provide(id, () => value)
        }
        if (!hasProvider(id)) {
          throw moduleFailure(id, `Installed chunk did not provide ${id}`)
        }
      })
      .finally(() => loading.delete(id))
    loading.set(id, promise)
    return promise
  }

  function plan(overlay, definitions, requested) {
    const incoming = new Map()
    const causes = new Map()
    const work = new Map()
    const native = new Map()
    const pending = new Map()
    const missing = new Map()

    function importsFor(id, source) {
      return source.imports ?? definitions.get(id)?.imports ?? none
    }

    for (const [id, source] of overlay) {
      if (isFactory(source.kind)) {
        indexImporters(incoming, id, importsFor(id, source))
      }
    }

    for (const [id, source] of overlay) {
      if (source.kind === 'root') {
        throw moduleFailure(id, `Protected module ${id}; host reload required`)
      }
      // a module booted unchanged is already fully linked, so it causes nothing
      if (source.boot === 'static' || (!isFactory(source.kind) && source.kind !== 'asset')) {
        continue
      }
      const paths = [{ id, previous: undefined }]
      const visited = new Set()
      for (const path of paths) {
        if (visited.has(path.id)) {
          continue
        }
        visited.add(path.id)
        let origins = causes.get(path.id)
        if (!origins) {
          origins = new Map()
          causes.set(path.id, origins)
        }
        origins.set(id, source)
        const cell = records.get(path.id)
        const effective = overlay.get(path.id)
        const kind = cell?.kind ?? effective?.kind
        if (effective?.protected && path.previous) {
          const chain = []
          for (let cursor = path; cursor; cursor = cursor.previous) {
            chain.push(cursor.id)
          }
          throw moduleFailure(id, `Host reload required: ${chain.toReversed().join(' → ')}`)
        }
        if (isLoaded(cell) && !cell.baseline && effective?.kind !== 'asset') {
          const chain = []
          for (let cursor = path; cursor; cursor = cursor.previous) {
            chain.push(cursor.id)
          }
          throw moduleFailure(id, `Host reload required: ${chain.toReversed().join(' → ')}`)
        }
        if (kind !== 'component' && kind !== 'stateful') {
          for (const parent of nativeParents(path.id) ?? none) {
            if (!overlay.has(parent)) {
              paths.push({ id: parent, previous: path })
            }
          }
          for (const parent of incoming.get(path.id) ?? none) {
            paths.push({ id: parent, previous: path })
          }
        }
      }
    }

    const wanted = new Set(activeLayers)
    for (const id of requested) {
      wanted.add(id)
    }
    for (const id of causes.keys()) {
      if (isLoaded(records.get(id))) {
        wanted.add(id)
      }
    }

    function requireNative({ key, names }, parent) {
      if (!hasProvider(key)) {
        if (loaders.has(key) || lazyLoaders.has(key)) {
          native.set(key, parent)
        } else {
          missing.set(key, parent)
        }
      } else if (!hasCompleteProvider(key) && lazyLoaders.has(key)) {
        const cell = records.get(key)
        if (names.some((name) => name === '*' || !cell.members?.has(name))) {
          native.set(key, parent)
        }
      }
    }

    for (const id of wanted) {
      const cell = records.get(id)
      const source = overlay.get(id)
      const origins =
        causes.get(id) ??
        (source?.kind === 'style' || source?.boot === 'static'
          ? new Map([[id, source]])
          : new Map())
      if (!source && !cell?.layer?.causes.size && !origins.size) {
        continue
      }
      if (source?.kind === 'worker') {
        continue
      }
      if (
        source &&
        isFactory(source.kind) &&
        !source.boot &&
        !hasProvider(id) &&
        (loaders.has(id) || lazyLoaders.has(id))
      ) {
        native.set(id, id)
        continue
      }
      if (source && isFactory(source.kind) && !definitions.has(id)) {
        pending.set(id, source)
      }
      const kind = source?.kind ?? cell?.kind
      if (!source && origins.size && !cell?.baseline) {
        throw moduleFailure(id, `No installed refresh factory for ${id}; host reload required`)
      }
      const definition = source ? definitions.get(id) : baselineDefinition(cell)
      const imports = isFactory(kind)
        ? source
          ? importsFor(id, source)
          : (definition?.imports ?? none)
        : none
      if (definition) {
        for (const edge of imports) {
          if (edge.lazy) {
            continue
          }
          const target = overlay.get(edge.key)
          if (target && (isFactory(target.kind) || target.kind === 'asset')) {
            wanted.add(edge.key)
          } else if (target?.kind !== 'style' && !safeStyleImport(edge)) {
            requireNative(edge, id)
          }
        }
      }
      if (!sameCauses(cell?.layer?.causes, origins)) {
        work.set(id, {
          id,
          source,
          kind,
          origins,
          previousOrigins: cell?.layer?.causes,
          imports,
          definition
        })
      }
    }
    if (!native.size && missing.size) {
      const [id, parent] = missing.entries().next().value
      throw unavailableInWindow(
        parent,
        `No installed provider in this window for ${id}, imported by ${parent}`
      )
    }
    return { work, native, pending, causes }
  }

  function stage(plan, capture, preflight) {
    const candidates = new Map()
    for (const [id, item] of plan.work) {
      const current = record(id)
      if (!item.kind) {
        candidates.set(id, undefined)
        continue
      }
      candidates.set(id, {
        ...indexes(item.imports),
        definition: item.definition,
        causes: item.origins,
        module: {
          exports: item.kind === 'asset' ? { default: item.source.url } : Object.create(null)
        },
        previous: current.layer?.module.exports,
        state: isFactory(item.kind) ? 'pending' : 'ready',
        item
      })
    }

    function run(id) {
      const slot = candidates.get(id)
      if (slot?.state !== 'pending') {
        return
      }
      slot.state = 'running'
      try {
        const hooks = capture(id)
        const { factory } = slot.definition
        factory(
          slot.module,
          slot.module.exports,
          (spec) => {
            const edge = slot.eager.get(spec)
            if (!edge) {
              throw new Error(`Undeclared static import ${spec}`)
            }
            if (!candidates.has(edge.key) && !hasProvider(edge.key) && safeStyleImport(edge)) {
              return empty
            }
            run(edge.key)
            return namespace(record(edge.key))
          },
          hooks.register,
          hooks.signatures,
          (spec) => onLazy(id, spec)
        )
        slot.state = 'ready'
      } catch (error) {
        if (error?.moduleId) {
          throw error
        }
        const message = typeof error === 'string' ? error : error?.message
        throw moduleFailure(
          id,
          `Failed to evaluate ${id}${typeof message === 'string' ? `: ${message}` : ''}`,
          error
        )
      }
    }

    visible = candidates
    try {
      for (const [id, slot] of candidates) {
        for (const edge of slot?.eager.values() ?? []) {
          const target = records.get(edge.key)
          if (target && (candidates.has(edge.key) || hasProvider(edge.key) || layer(target))) {
            for (const name of edge.names) {
              if (name !== '*' && !readExport(target, name)) {
                if (!layer(target) && !target.baseline && !isLoaded(target)) {
                  throw unavailableInWindow(
                    id,
                    `No installed export ${name} in this window from ${edge.key}, imported by ${id}`
                  )
                }
                throw moduleFailure(id, `${id} cannot import ${name} from ${edge.key}`)
              }
            }
          } else if (!safeStyleImport(edge)) {
            throw moduleFailure(id, `${id} has no provider for ${edge.key}`)
          }
        }
      }
      for (const id of candidates.keys()) {
        run(id)
      }
      preflight(candidates)
    } finally {
      visible = undefined
      for (const slot of candidates.values()) {
        if (slot) {
          slot.previous = undefined
          slot.item = undefined
        }
      }
    }
    return {
      withStaged(read) {
        const previous = visible
        visible = candidates
        try {
          return read()
        } finally {
          visible = previous
        }
      },
      commit() {
        for (const [id, slot] of candidates) {
          const cell = record(id)
          if (slot?.causes.size) {
            activeLayers.add(id)
          } else {
            activeLayers.delete(id)
          }
          if (slot) {
            cell.layer = {
              eager: slot.eager,
              lazy: slot.lazy,
              module: slot.module,
              definition: slot.definition,
              causes: slot.causes
            }
          } else {
            cell.layer = undefined
            if (!isLoaded(cell) && !hasProvider(id)) {
              records.delete(id)
            }
          }
        }
        candidates.clear()
      }
    }
  }

  return {
    provide,
    reuseProvider,
    provideLoader(id, load) {
      loaders.set(id, load)
      loaderGroups = undefined
    },
    /** Registers the factory a guarded boot evaluates for a module the installed build keeps native. */
    bootFactory(id, kind, thunk) {
      bootFactories.set(id, { kind, thunk })
    },
    /** Records the imports of a module no boot can evaluate, so the boot refuses to link past it. */
    bootNative(id, keys) {
      bootNatives.set(id, keys)
    },
    bootNativeEdges: () => bootNatives,
    bootIds: () => bootFactories.keys(),
    bootKind: (id) => bootFactories.get(id)?.kind,
    bootDefinition(id) {
      const entry = bootFactories.get(id)
      if (entry) {
        entry.definition ??= factoryDefinition(...entry.thunk())
        return entry.definition
      }
    },
    /** Modules one installed loader evaluates together; none when the module has no loader. */
    chunkMates(id) {
      const load = loaders.get(id)
      if (!load) {
        return none
      }
      if (!loaderGroups) {
        loaderGroups = new Map()
        for (const [key, fn] of loaders) {
          let group = loaderGroups.get(fn)
          if (!group) {
            group = []
            loaderGroups.set(fn, group)
          }
          group.push(key)
        }
      }
      return loaderGroups.get(load) ?? none
    },
    hasLazyProvider: (id) => lazyLoaders.has(id),
    provideLazy(id, load) {
      if (!lazyLoaders.has(id)) {
        lazyLoaders.set(id, load)
      }
    },
    baseline(id, kind, imports, factory, exports, reexports, locals) {
      const cell = record(id)
      cell.kind = kind
      cell.baseline = factory ? () => [imports, factory, exports, reexports, locals] : imports
    },
    loaded(id, imports = none, read) {
      const cell = record(id)
      if (read) {
        addProvider(cell, read)
      }
      if (!isLoaded(cell)) {
        cell.imports = imports
        if (nativeImporters) {
          indexInstalled(nativeImporters, id, imports)
        }
      }
    },
    lazyEdge(id, spec) {
      const cell = records.get(id)
      const edge = (cell?.layer?.lazy ?? baselineEdges(cell)?.lazy)?.get(spec)
      if (!edge) {
        throw moduleFailure(id, `Undeclared lazy import ${spec} in ${id}`)
      }
      return edge.key
    },
    loadNative,
    hasProvider,
    hasCompleteProvider,
    hasLayer: (id) => Boolean(records.get(id)?.layer),
    namespace(id) {
      const cell = records.get(id)
      if (cell && (cell.layer || hasProvider(id))) {
        return namespace(cell)
      }
    },
    plan,
    stage,
    counts() {
      let active = 0
      for (const id of activeLayers) {
        if (records.get(id).layer.causes.has(id)) {
          active++
        }
      }
      return { active, retained: activeLayers.size }
    }
  }
}
