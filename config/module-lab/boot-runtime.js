import { moduleFailure, sameArtifact } from './module-registry.js'

const PLACEHOLDER_DIGEST = '0'.repeat(64)
const bootBinding = 'quirky-boot'
const entryPage = /\/local-(index|popout|space)\.html(?:[?#]|$)/

/** The desktop entry named by the companion page URL, known before any snapshot arrives. */
export function entryOfLocation(location) {
  return entryPage.exec(location?.href ?? '')?.[1]
}

/** Whether the snapshot asks this entry's next boot to evaluate its root overlays. */
export function bootSelects(snapshot, entry) {
  return Boolean(entry && snapshot.boot?.entries.includes(entry))
}

/**
 * Root overlays a window cannot hot-apply. An entry the snapshot's boot does not name never
 * evaluates them, so they are irrelevant to it. Without a boot, every window must defer them.
 */
export function rootsAreRelevant(snapshot, entry) {
  return !snapshot.boot || !entry || snapshot.boot.entries.includes(entry)
}

export function rootSources(snapshot) {
  return snapshot.modules.filter(({ kind }) => kind === 'root')
}

/** Whether the roots in the snapshot are exactly the ones this window already booted with. */
export function rootsMatchBoot(snapshot, booted) {
  const roots = rootSources(snapshot)
  return (
    roots.length === booted.size &&
    roots.every((source) => sameArtifact(source, booted.get(source.id)))
  )
}

function evaluationKind(kind) {
  return kind === 'root' || kind === 'stateful' ? 'helper' : kind
}

function pseudoSource(id, kind, imports) {
  return {
    id,
    kind: evaluationKind(kind),
    imports,
    bindingId: bootBinding,
    digest: PLACEHOLDER_DIGEST,
    url: `boot:${id}`,
    pseudo: true,
    boot: 'static',
    protected: kind === 'root'
  }
}

/**
 * Chooses every module a boot evaluates through the registry instead of natively. A module that
 * is evaluated natively imports its dependencies natively, so anything that reaches an overlay or
 * shares an installed chunk with one must be evaluated here too; the entry always is.
 *
 * Throws a module failure naming the first module that has no factory, because the boot cannot
 * run it and the change needs an isolated build.
 *
 * @param {{ entryModule: string, sources: Array<{id: string, kind: string}>, registry: object }} input
 */
export function planBoot({ entryModule, sources, registry }) {
  const importers = new Map()
  const link = (importer, key) => {
    let parents = importers.get(key)
    if (!parents) {
      parents = new Set()
      importers.set(key, parents)
    }
    parents.add(importer)
  }
  for (const id of registry.bootIds()) {
    for (const { key } of registry.bootDefinition(id).imports) {
      link(id, key)
    }
  }
  for (const [id, keys] of registry.bootNativeEdges()) {
    for (const key of keys) {
      link(id, key)
    }
  }
  const real = new Map()
  const omega = new Set([entryModule])
  const queue = [entryModule]
  for (const source of sources) {
    if (source.kind === 'style' || source.kind === 'worker') {
      continue
    }
    real.set(source.id, source)
    queue.push(source.id)
    if (source.kind !== 'asset') {
      omega.add(source.id)
    }
  }
  const admit = (id) => {
    if (!omega.has(id)) {
      omega.add(id)
      queue.push(id)
    }
  }
  const expanded = new Set()
  for (const id of queue) {
    for (const parent of importers.get(id) ?? []) {
      admit(parent)
    }
    const mates = registry.chunkMates(id)
    if (expanded.has(mates)) {
      continue
    }
    expanded.add(mates)
    for (const mate of mates) {
      if (registry.bootDefinition(mate)) {
        admit(mate)
      }
    }
  }
  for (const id of omega) {
    if (!real.has(id) && !registry.bootDefinition(id)) {
      throw moduleFailure(
        id,
        `A window boot cannot evaluate ${id}; this change needs an isolated build`
      )
    }
  }
  return { omega, real }
}

/**
 * The window's record of what its boot evaluated. It supplies the overlay entries that keep the
 * booted graph stable across later revisions, and marks which sources still match the boot.
 */
export function createBootState({ entryModule, planned, registry }) {
  const { omega, real } = planned
  const artifacts = new Map()
  const pseudo = new Map()
  const roots = new Map()
  const protectedIds = new Set()
  for (const id of omega) {
    const source = real.get(id)
    if (source) {
      artifacts.set(id, source)
      if (source.kind === 'root') {
        roots.set(id, source)
        protectedIds.add(id)
      }
    }
    // A detached live overlay returns to its installed factory without loading the native entry.
    const baseline = registry.bootDefinition(id)
    if (baseline) {
      const placeholder = pseudoSource(id, registry.bootKind(id), baseline.imports)
      pseudo.set(id, placeholder)
      if (!source) {
        artifacts.set(id, placeholder)
      }
      if (placeholder.protected) {
        protectedIds.add(id)
      }
    }
  }
  return {
    entryModule,
    omega,
    roots,
    /** Marks a snapshot source that belongs to the boot as unchanged or changed since. */
    tag(source) {
      const booted = artifacts.get(source.id)
      if (!booted || booted.pseudo) {
        return booted ? { ...source, boot: 'live' } : source
      }
      return sameArtifact(source, booted)
        ? {
            ...source,
            kind: evaluationKind(source.kind),
            boot: 'static',
            protected: protectedIds.has(source.id)
          }
        : { ...source, boot: 'live' }
    },
    /** Adds the placeholder for every booted module the snapshot does not overlay. */
    fill(overlay) {
      for (const id of omega) {
        if (!overlay.has(id) && pseudo.has(id)) {
          overlay.set(id, pseudo.get(id))
        }
      }
    },
    /** A module that shares an installed chunk with a booted one cannot be loaded natively. */
    checkNative(id, importer) {
      for (const mate of registry.chunkMates(id)) {
        if (omega.has(mate)) {
          throw moduleFailure(
            importer,
            `${id} shares an installed chunk with ${mate}, which this window booted from source`
          )
        }
      }
    }
  }
}

/**
 * Waits for React to first commit a tree with content. It chains the devtools commit hook, which
 * React re-reads on every commit. `promise` rejects after `timeout`; `cancel` drops the timer.
 */
export function whenFirstCommit(host, timeout) {
  const { promise, resolve, reject } = Promise.withResolvers()
  const timer = setTimeout(
    () => reject(new Error('The booted window did not finish its first render')),
    timeout
  )
  const done = () => {
    clearTimeout(timer)
    resolve()
  }
  const hook = host.__REACT_DEVTOOLS_GLOBAL_HOOK__
  if (hook && typeof hook.onCommitFiberRoot === 'function') {
    const previous = hook.onCommitFiberRoot
    hook.onCommitFiberRoot = function (id, root, ...rest) {
      const result = Reflect.apply(previous, this, [id, root, ...rest])
      if (root?.current?.child) {
        done()
      }
      return result
    }
  } else {
    if (host.requestAnimationFrame) {
      host.requestAnimationFrame(() => host.requestAnimationFrame(done))
    } else {
      done()
    }
  }
  return { promise, cancel: () => clearTimeout(timer) }
}
