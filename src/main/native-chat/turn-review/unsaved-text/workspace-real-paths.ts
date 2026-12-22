import { realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isPathInsideOrEqual } from '../../../../shared/cross-platform-path'

/** Where a path really is, following links in whatever part of it exists. */
export async function realLocation(path: string): Promise<string> {
  const absolute = resolve(path)
  try {
    return await realpath(absolute)
  } catch {
    const parent = dirname(absolute)
    return parent === absolute ? absolute : join(await realLocation(parent), basename(absolute))
  }
}

/** Real location → requested spelling, leaving out every path that ends up outside the workspace. */
export async function locateInWorkspace(
  root: string,
  paths: readonly string[]
): Promise<Map<string, string>> {
  const realRoot = await realLocation(root)
  const located = new Map<string, string>()
  for (const path of paths) {
    const real = await realLocation(resolve(root, path))
    // Why: a link requested beside its target must not take the text meant for the target.
    const isOwnSpelling = resolve(realRoot, path) === real
    if (isPathInsideOrEqual(realRoot, real) && (isOwnSpelling || !located.has(real))) {
      located.set(real, path)
    }
  }
  return located
}
