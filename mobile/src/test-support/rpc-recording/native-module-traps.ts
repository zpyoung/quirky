/**
 * A partial stands in for part of a package and throws on any unlisted read; a store reads every
 * member as a throwing function.
 *
 * `__esModule` decides interop: `true` binds the trap itself as the module (the loader's refusing
 * proxy and default/namespace-imported partials); a store answers `undefined` because the store is
 * the default export.
 */
export function partialNativeModule(module: string, members: Record<string, unknown>): unknown {
  return new Proxy(members, {
    get: (target, key) => {
      if (typeof key === 'string') {
        if (key !== '__esModule' && !(key in target)) {
          throw new Error(`Unsubstituted native member: ${module}.${key}`)
        }
        return target[key]
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a symbol key cannot index the declared string record; the trap reads whatever the member object holds there.
      return (target as Record<symbol, unknown>)[key]
    }
  })
}

/** A device event source with no events: registration succeeds, nothing is ever delivered. */
export function silentNativeSubscription(): { remove: () => void } {
  return { remove: () => {} }
}

/** A native store: the members a recording declared, and a throwing call for every other. */
export function nativeStoreModule(module: string, declared: Record<string, unknown> = {}): unknown {
  return new Proxy(declared, {
    get: (target, key) => {
      if (key === '__esModule') {
        return undefined
      }
      if (typeof key === 'string' && key in target) {
        return target[key]
      }
      return (...args: unknown[]) => {
        void args
        throw new Error(`Native store reached during recording: ${module}.${String(key)}`)
      }
    }
  })
}
