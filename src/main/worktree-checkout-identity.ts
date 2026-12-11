import { lstat, open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { parseGitdirMarkerPayload } from '../shared/gitdir-marker-payload'
import { resolveGitMetadataPath } from '../shared/git-metadata-path'
import { isDefinitiveAbsence } from '../shared/definitive-filesystem-absence'

export type WorktreeCheckoutIdentity = { directory: string; marker: string | null; gitdir?: string }

export async function directoryIdentity(path: string): Promise<string | undefined> {
  try {
    const stat = await lstat(path)
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}:${stat.birthtimeMs}` : undefined
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return undefined
    }
    throw error
  }
}

export async function readWorktreeCheckoutIdentity(
  path: string,
  markerBasePath = path
): Promise<WorktreeCheckoutIdentity | undefined> {
  const stats = await lstat(path).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return undefined
    }
    throw error
  })
  if (!stats) {
    return undefined
  }
  if (!stats.isDirectory()) {
    throw new WorktreeCheckoutChangedError(path)
  }
  const directory = `${stats.dev}:${stats.ino}:${stats.birthtimeMs}`
  let marker: string | null = null
  let gitdirIdentity: string | undefined
  const gitfile = await open(
    join(path, '.git'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  ).catch((error: unknown) => {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return undefined
  })
  if (gitfile) {
    try {
      const stat = await gitfile.stat({ bigint: true })
      if (!stat.isFile() || stat.size > 65536n) {
        throw new WorktreeCheckoutChangedError(path)
      }
      const pointer = parseGitdirMarkerPayload(await gitfile.readFile('utf8'))
      const gitdir = pointer && resolveGitMetadataPath(markerBasePath, pointer)
      if (!gitdir) {
        throw new WorktreeCheckoutChangedError(path)
      }
      marker = JSON.stringify([
        gitdir,
        stat.dev.toString(),
        stat.ino.toString(),
        stat.birthtimeNs.toString()
      ])
      gitdirIdentity = await directoryIdentity(gitdir)
    } finally {
      await gitfile.close()
    }
  }
  if ((await directoryIdentity(path)) !== directory) {
    throw new WorktreeCheckoutChangedError(path)
  }
  return { directory, marker, ...(gitdirIdentity ? { gitdir: gitdirIdentity } : {}) }
}

export class WorktreeCheckoutChangedError extends Error {
  constructor(path: string) {
    super(
      `A different checkout is now at ${path}; Quirky left it in place. Delete it again to remove it.`
    )
  }
}

export async function assertWorktreeCheckoutIdentity(
  path: string,
  expected: WorktreeCheckoutIdentity | undefined
): Promise<void> {
  const current = await readWorktreeCheckoutIdentity(path)
  if (
    current?.directory !== expected?.directory ||
    current?.marker !== expected?.marker ||
    current?.gitdir !== expected?.gitdir
  ) {
    throw new WorktreeCheckoutChangedError(path)
  }
}
