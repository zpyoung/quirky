import { lstat, readlink, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/definitive-filesystem-absence'
import { isDescendantOrEqualExact } from '../../../ipc/filesystem-path-containment'

const MAX_LINK_HOPS = 40

/**
 * Where an absolute path really is, following every link, a link whose target is missing included.
 * Null when that can't be shown.
 */
export async function realLocation(path: string, hops = 0): Promise<string | null> {
  if (!isAbsolute(path)) {
    return null
  }
  const name = basename(path)
  const parent = dirname(path)
  // a `..` after a link leaves the target's folder; `resolve` and Bun's `realpath` leave the link's
  if (path.split('/').includes('..')) {
    const from = await realLocation(parent, hops)
    if (from === null) {
      return null
    }
    return name === '..' ? parentOfFolder(from) : realLocation(join(from, name), hops)
  }
  try {
    return await realpath(path)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return null
    }
  }
  const realParent = parent === path ? null : await realLocation(parent, hops)
  if (realParent === null) {
    return null
  }
  const here = join(realParent, name)
  let target: string
  try {
    if (!(await lstat(here)).isSymbolicLink()) {
      return null
    }
    target = await readlink(here)
  } catch (error) {
    return isDefinitiveAbsence(error) ? here : null
  }
  if (hops >= MAX_LINK_HOPS) {
    return null
  }
  return realLocation(isAbsolute(target) ? target : `${realParent}/${target}`, hops + 1)
}

/** Null when `path`, a real location, is not a folder that exists. */
async function parentOfFolder(path: string): Promise<string | null> {
  const isFolder = await lstat(path).then(
    (entry) => entry.isDirectory(),
    () => false
  )
  return isFolder ? dirname(path) : null
}

/**
 * Finds each requested path of a workspace on disk. `located` maps a real location to the requested
 * spelling; `refused` holds the paths not shown to be inside the workspace. `settle` may give up on
 * a lookup by answering null.
 */
export async function locateInWorkspace(
  root: string,
  paths: readonly string[],
  settle: <T>(lookup: Promise<T>) => Promise<T | null>
): Promise<{ located: Map<string, string>; refused: string[] }> {
  const located = new Map<string, string>()
  const realRoot = await settle(realLocation(root))
  if (realRoot === null) {
    return { located, refused: [...paths] }
  }
  const found = await Promise.all(
    paths.map(async (path) => ({
      path,
      real: await settle(realLocation(isAbsolute(path) ? path : `${realRoot}/${path}`))
    }))
  )
  const refused: string[] = []
  for (const { path, real } of found) {
    // Why exact: both are real paths, and a byte-exact disk keeps two Unicode forms apart.
    if (real === null || !isDescendantOrEqualExact(real, realRoot)) {
      refused.push(path)
      continue
    }
    // Why: a link requested beside its target must not take the text meant for the target.
    const isOwnSpelling = resolve(realRoot, path) === real
    if (isOwnSpelling || !located.has(real)) {
      located.set(real, path)
    }
  }
  return { located, refused }
}
