import { existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from 'node:fs'
import path from 'node:path'

/**
 * Makes `<sourceDir>/<dir>/node_modules` a real directory whose entries (dot entries included)
 * symlink to the baseline's. pnpm refuses a symlinked node_modules, and linking per entry keeps
 * anything pnpm writes at the top level inside the output instead of the baseline.
 */
export function linkBaselineModules({ baseline, sourceDir, dir }) {
  const modules = path.join(baseline, dir, 'node_modules')
  if (!existsSync(modules)) {
    return
  }
  const realModules = realpathSync(modules)
  const target = path.join(sourceDir, dir, 'node_modules')
  mkdirSync(target, { recursive: true })
  for (const name of readdirSync(realModules)) {
    symlinkSync(path.join(realModules, name), path.join(target, name))
  }
}
