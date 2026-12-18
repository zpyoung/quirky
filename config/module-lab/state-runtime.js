import { LOCAL_MODULE_LIFECYCLE_EXPORT } from '../../src/shared/local-modules/lifecycle.ts'

/** @typedef {import('../../src/shared/local-modules/lifecycle.ts').LocalModuleLifecycleRuntime} LocalModuleLifecycleRuntime */
/** @typedef {<T>(callback: () => T) => T} WithStaged */

/** @type {Map<string, LocalModuleLifecycleRuntime>} */
const owners = new Map()

/** @param {string} id @param {LocalModuleLifecycleRuntime} runtime */
export function registerState(id, runtime) {
  if (owners.has(id)) {
    throw new Error(`State owner already registered for ${id}`)
  }
  owners.set(id, runtime)
}

/** @param {string} id @param {readonly unknown[]} errors */
function reportCleanupErrors(id, errors) {
  if (errors.length > 0) {
    console.error(new AggregateError(errors, `Failed to dispose local module state for ${id}`))
  }
}

/**
 * @param {Record<string, unknown>} namespace
 * @param {WithStaged} [withStaged]
 * @returns {unknown}
 */
function stagedLifecycle(namespace, withStaged) {
  if (!withStaged) {
    return namespace[LOCAL_MODULE_LIFECYCLE_EXPORT]
  }
  return withStaged(() => {
    const replacement = namespace[LOCAL_MODULE_LIFECYCLE_EXPORT]
    if (typeof replacement !== 'object' || replacement === null) {
      return replacement
    }
    /** @param {unknown} method */
    const wrap = (method) => {
      if (typeof method !== 'function') {
        return method
      }
      return (/** @type {unknown[]} */ ...args) =>
        withStaged(() => Reflect.apply(method, replacement, args))
    }
    return {
      stateVersion: 'stateVersion' in replacement ? replacement.stateVersion : undefined,
      decodeState: wrap('decodeState' in replacement ? replacement.decodeState : undefined),
      prepare: wrap('prepare' in replacement ? replacement.prepare : undefined)
    }
  })
}

/**
 * Stage and activate in one synchronous turn. Snapshot the old implementation against the live
 * graph, then decode and prepare the replacement against the candidate graph.
 * @param {string} id
 * @param {Record<string, unknown> | undefined} _previousNamespace
 * @param {Record<string, unknown> | undefined} nextNamespace
 * @param {WithStaged} [withStaged]
 */
export function stageState(id, _previousNamespace, nextNamespace, withStaged) {
  const owner = owners.get(id)
  if (!owner) {
    throw new Error(`Cannot hot-swap ${id}: no installed state owner; host reload required`)
  }
  const prepared =
    nextNamespace === undefined
      ? owner.prepareInstalled()
      : owner.prepare(stagedLifecycle(nextNamespace, withStaged))
  return {
    commit() {
      const retirement = prepared.activate()
      void retirement.settled.then((errors) => reportCleanupErrors(id, errors))
    },
    discard() {
      reportCleanupErrors(id, prepared.discard())
    }
  }
}
