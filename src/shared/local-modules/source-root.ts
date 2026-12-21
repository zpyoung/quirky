import type { BigIntStats } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

export const UNSAFE_LOCAL_PATH_CHARACTERS = /[:\\\p{Cc}]/u

export type SourceIdentity = Readonly<{ dev: string; ino: string }>
export type SourceRoot = Readonly<{ root: string; rootIdentity: SourceIdentity }>

function checkLocalPath(path: string): void {
  if (path.startsWith('//') || UNSAFE_LOCAL_PATH_CHARACTERS.test(path)) {
    throw new Error('Local module paths must refer to a native local folder.')
  }
}

export async function statIfPresent(path: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

export function sourceIdentity(stats: BigIntStats): SourceIdentity {
  return { dev: stats.dev.toString(), ino: stats.ino.toString() }
}

async function enclosingRoot(cwd: string): Promise<string> {
  let folderRoot: string | undefined
  let current = cwd
  for (;;) {
    // A linked Git worktree has a regular .git file. Its contents are not needed.
    const git = await statIfPresent(join(current, '.git'))
    if (git?.isDirectory() || git?.isFile()) {
      return current
    }
    if (!folderRoot) {
      const src = join(current, 'src')
      if (
        (await statIfPresent(src))?.isDirectory() &&
        ((await statIfPresent(join(src, 'shared')))?.isDirectory() ||
          (await statIfPresent(join(src, 'main')))?.isDirectory() ||
          ((await statIfPresent(join(src, 'renderer')))?.isDirectory() &&
            (await statIfPresent(join(src, 'renderer', 'src')))?.isDirectory()))
      ) {
        folderRoot = current
      }
    }
    const parent = dirname(current)
    if (parent === current) {
      return folderRoot ?? cwd
    }
    current = parent
  }
}

export async function resolveLocalModuleRoot(
  workingDirectory: string,
  explicitRoot?: string
): Promise<SourceRoot & { base: string }> {
  checkLocalPath(workingDirectory)
  if (explicitRoot !== undefined) {
    checkLocalPath(explicitRoot)
  }
  if (!isAbsolute(workingDirectory)) {
    throw new Error('Local modules need an absolute working folder.')
  }
  const cwd = await realpath(workingDirectory)
  checkLocalPath(cwd)
  const cwdStats = await lstat(cwd, { bigint: true })
  if (!cwdStats.isDirectory()) {
    throw new Error(`Local module working folder is not a directory: ${cwd}`)
  }
  const root =
    explicitRoot === undefined
      ? await enclosingRoot(cwd)
      : await realpath(resolve(cwd, explicitRoot))
  checkLocalPath(root)
  const stats = root === cwd ? cwdStats : await lstat(root, { bigint: true })
  if (!stats.isDirectory()) {
    throw new Error(`Local module root is not a directory: ${root}`)
  }
  return {
    root,
    rootIdentity: sourceIdentity(stats),
    base: explicitRoot === undefined ? relative(root, cwd) : ''
  }
}
