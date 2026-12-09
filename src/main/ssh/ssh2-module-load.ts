import { createRequire } from 'node:module'
import type * as Ssh2 from 'ssh2'

const requireFromMain = createRequire(__filename)
let cached: typeof Ssh2 | null = null

/** Loads ssh2 on first use; requiring it at startup delays the main process before any window. */
export function loadSsh2(): typeof Ssh2 {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: requireFromMain returns unknown; ssh2 is the module being required.
  cached ??= requireFromMain('ssh2') as typeof Ssh2
  return cached
}

/** Loads ssh2 during startup for profiles with saved SSH targets, so they keep their previous timing. */
export function preloadSsh2(): void {
  try {
    loadSsh2()
  } catch (error) {
    // A broken ssh2 install surfaces at connect time instead of crashing startup.
    console.warn('[ssh] could not preload ssh2:', error)
  }
}
