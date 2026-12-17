const empty = Object.freeze(Object.create(null))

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

export function factoryDefinition(imports, factory, exports, reexports = [], localBindings = []) {
  const aliases = new Map()
  const stars = []
  for (const entry of reexports) {
    if (entry.exported === '*') {
      stars.push(entry.spec)
    } else {
      aliases.set(entry.exported, entry)
    }
  }
  return {
    imports,
    factory,
    exports: exports && new Set(exports),
    aliases,
    stars,
    locals: new Map(localBindings.map(({ exported, local }) => [exported, local]))
  }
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

function indexImporters(index, id, imports) {
  for (const edge of imports) {
    if (!edge.lazy) {
      let parents = index.get(edge.key)
      if (!parents) {
        parents = new Set()
        index.set(edge.key, parents)
      }
      parents.add(id)
    }
  }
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
  const nativeImporters = new Map()
  const activeLayers = new Set()
  const loaders = new Map()
  const lazyLoaders = new Map()
  const loading = new Map()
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

  function nativeProvider(cell, name) {
    const read = cell.members?.get(name)
    if (read) {
      return read()
    }
    for (const get of cell.providers ?? []) {
      const value = get()
      if (value && Object.hasOwn(value, name)) {
        return value
      }
    }
  }

  function readExport(cell, name, path) {
    const current = layer(cell)
    const definition = current ? current.definition : cell.baseline?.definition
    const raw = current ? current.module.exports : nativeProvider(cell, name)
    const declared = definition?.exports
      ? definition.exports.has(name)
      : raw && Object.hasOwn(raw, name)
    const eager = current?.eager ?? cell.baseline?.edges.eager
    if (declared) {
      const alias = definition?.aliases.get(name)
      const edge = alias && eager?.get(alias.spec)
      if (!edge) {
        return {
          cell,
          local: definition?.locals.get(name) ?? name,
          raw,
          name,
          initialized: !current || Object.hasOwn(raw, name)
        }
      }
      if (alias.imported === '*') {
        return { cell: record(edge.key), local: '*', namespace: true }
      }
    } else if (!definition?.stars.length || name === 'default') {
      return
    }

    path ??= new Set()
    const visit = `${cell.id}\0${name}`
    if (path.has(visit)) {
      return
    }
    path.add(visit)
    try {
      const alias = definition?.aliases.get(name)
      if (alias) {
        const edge = eager?.get(alias.spec)
        return edge && readExport(record(edge.key), alias.imported, path)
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
    const definition = current ? current.definition : cell.baseline?.definition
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
      for (const key of cell.members?.keys() ?? []) {
        include(key)
      }
      for (const get of cell.providers ?? []) {
        for (const key of Object.keys(get() ?? empty)) {
          include(key)
        }
      }
    }
    for (const spec of definition?.stars ?? []) {
      const edge = (current?.eager ?? cell.baseline?.edges.eager)?.get(spec)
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

  function provide(id, read, names) {
    const cell = record(id)
    if (names) {
      cell.members ??= new Map()
      for (const name of names) {
        cell.members.set(name, read)
      }
    } else {
      cell.providers ??= new Set()
      cell.providers.add(read)
    }
  }

  function hasProvider(id) {
    const cell = records.get(id)
    return Boolean(cell?.providers || cell?.members)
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
        if (direct && !hasProvider(id)) {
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
      return source
        ? (source.imports ?? definitions.get(id)?.imports ?? [])
        : (records.get(id)?.imports ?? [])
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
      if (!isFactory(source.kind) && source.kind !== 'asset') {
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
        const kind = cell?.baseline?.kind ?? effective?.kind
        if (cell?.imports && !cell.baseline && effective?.kind !== 'asset') {
          const chain = []
          for (let cursor = path; cursor; cursor = cursor.previous) {
            chain.push(cursor.id)
          }
          throw moduleFailure(id, `Host reload required: ${chain.toReversed().join(' → ')}`)
        }
        if (kind !== 'component' && kind !== 'stateful') {
          for (const parent of nativeImporters.get(path.id) ?? []) {
            if (!overlay.has(parent)) {
              paths.push({ id: parent, previous: path })
            }
          }
          for (const parent of incoming.get(path.id) ?? []) {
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
      if (records.get(id)?.imports) {
        wanted.add(id)
      }
    }

    function requireNative(id, parent) {
      if (!hasProvider(id)) {
        if (loaders.has(id) || lazyLoaders.has(id)) {
          native.set(id, parent)
        } else {
          missing.set(id, parent)
        }
      }
    }

    for (const id of wanted) {
      const cell = records.get(id)
      const source = overlay.get(id)
      const origins =
        causes.get(id) ?? (source?.kind === 'style' ? new Map([[id, source]]) : new Map())
      if (!source && !cell?.layer?.causes.size && !origins.size) {
        continue
      }
      if (source?.kind === 'worker') {
        continue
      }
      if (
        source &&
        isFactory(source.kind) &&
        !hasProvider(id) &&
        (loaders.has(id) || lazyLoaders.has(id))
      ) {
        native.set(id, id)
        continue
      }
      if (source && isFactory(source.kind) && !definitions.has(id)) {
        pending.set(id, source)
      }
      const baseline = cell?.baseline
      const kind = source?.kind ?? baseline?.kind
      if (!source && origins.size && !baseline) {
        throw moduleFailure(id, `No installed refresh factory for ${id}; host reload required`)
      }
      const definition = source ? definitions.get(id) : baseline?.definition
      if (definition) {
        for (const edge of importsFor(id, source)) {
          if (edge.lazy) {
            continue
          }
          const target = overlay.get(edge.key)
          if (target && (isFactory(target.kind) || target.kind === 'asset')) {
            wanted.add(edge.key)
          } else if (target?.kind !== 'style' && !safeStyleImport(edge)) {
            requireNative(edge.key, id)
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
          imports: isFactory(kind) ? importsFor(id, source) : [],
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
                if (!layer(target) && !target.baseline && !target.imports) {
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
            if (!cell.imports && !hasProvider(id)) {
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
    provideLoader(id, load) {
      loaders.set(id, load)
    },
    provideLazy(id, load) {
      if (!lazyLoaders.has(id)) {
        lazyLoaders.set(id, load)
      }
    },
    baseline(id, kind, imports, factory, exports, reexports, locals) {
      record(id).baseline = {
        kind,
        edges: indexes(imports),
        definition: factoryDefinition(imports, factory, exports, reexports, locals)
      }
    },
    loaded(id, imports = []) {
      const cell = record(id)
      if (!cell.imports) {
        cell.imports = imports
        indexImporters(nativeImporters, id, imports)
      }
    },
    lazyEdge(id, spec) {
      const cell = records.get(id)
      const edge = (cell?.layer?.lazy ?? cell?.baseline?.edges.lazy)?.get(spec)
      if (!edge) {
        throw moduleFailure(id, `Undeclared lazy import ${spec} in ${id}`)
      }
      return edge.key
    },
    loadNative,
    hasProvider,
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
