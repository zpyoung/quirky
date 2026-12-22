import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..', '..')

export const NODE_GYP_REBUILD_TIMEOUT_MS = 300_000

/**
 * A node-gyp rebuild of the addon in `packageDir`. The cwd is its physical directory: gyp resolves
 * the node-addon-api hop against the cwd, and from pnpm's link path that hop escapes the store.
 */
export function nodeGypRebuildInvocation(
  arch,
  packageDir,
  nodeGypEntry = join(ROOT, 'node_modules', 'node-gyp', 'bin', 'node-gyp.js')
) {
  return {
    args: [nodeGypEntry, 'rebuild', `--arch=${arch}`],
    cwd: realpathSync(packageDir)
  }
}
