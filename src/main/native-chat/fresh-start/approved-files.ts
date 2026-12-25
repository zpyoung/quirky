// The files a person named in their messages, each at the contents they approved.

import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { ApprovedFile } from './fresh-start-records'

const NAMED_FILES_MAX = 20
const FILE_BYTES_MAX = 5 * 1024 * 1024

export type FileNow = { digest: string } | { problem: 'missing' | 'not_a_file' | 'too_large' }

/** What a path holds now. */
export async function fileNow(directory: string, path: string): Promise<FileNow> {
  // O_NONBLOCK keeps a pipe with this name from hanging the read.
  const handle = await open(
    resolve(directory, path),
    constants.O_RDONLY | constants.O_NONBLOCK
  ).catch(() => null)
  if (!handle) {
    return { problem: 'missing' }
  }
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) {
      return { problem: 'not_a_file' }
    }
    if (stats.size > FILE_BYTES_MAX) {
      return { problem: 'too_large' }
    }
    return {
      digest: createHash('sha256')
        .update(await handle.readFile())
        .digest('hex')
    }
  } catch {
    return { problem: 'missing' }
  } finally {
    await handle.close()
  }
}

type NamedPath = { path: string; isMention: boolean }

/** `@path`, and what stands in backticks. Whether it is a file is asked afterwards. */
function pathsIn(text: string): NamedPath[] {
  const named = [
    ...[...text.matchAll(/(?:^|[\s(])@"?([^\s"`]+)/g)].map(([, path = '']) => ({
      path,
      isMention: true
    })),
    ...[...text.matchAll(/`([^`\n]{1,400})`/g)].map(([, path = '']) => ({ path, isMention: false }))
  ]
  return named
    .map(({ path, isMention }) => ({
      path: path.replace(/[.,;:!?)\]]+$/, '').replace(/:\d+(?:[:-]\d+)?$/, ''),
      isMention
    }))
    .filter(({ path }) => path !== '')
}

type FoundPath = { inside: string } | 'outside' | 'missing'

async function findIn(root: string, path: string): Promise<FoundPath> {
  const real = await realpath(resolve(root, path)).catch(() => null)
  if (real === null) {
    return 'missing'
  }
  const inside = relative(root, real)
  const isInside =
    inside !== '' && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)
  return isInside ? { inside } : 'outside'
}

/** `attached` are the person's own attachments, which may be kept outside the workspace. `missing`
 *  holds what they clearly named as a file and isn't there. */
export async function filesNamedIn(
  texts: readonly string[],
  attached: readonly string[],
  directory: string
): Promise<{ files: ApprovedFile[]; missing: string[] }> {
  const root = await realpath(directory)
  const files = new Map<string, string>()
  const missing = new Set<string>()
  const add = async (path: string): Promise<void> => {
    if (files.size >= NAMED_FILES_MAX || files.has(path)) {
      return
    }
    const now = await fileNow(root, path)
    if ('digest' in now) {
      files.set(path, now.digest)
    }
  }
  for (const path of attached) {
    await add(path)
    if (!files.has(path)) {
      missing.add(path)
    }
  }
  // The newest words name what matters now.
  for (const { path, isMention } of texts.toReversed().flatMap(pathsIn)) {
    const found = await findIn(root, path)
    if (typeof found === 'object') {
      await add(found.inside)
    } else if (found === 'missing' && isMention && /[./]/.test(path) && !isAbsolute(path)) {
      missing.add(path)
    }
  }
  return {
    files: [...files].map(([path, digest]) => ({ path, digest })),
    missing: [...missing].slice(0, NAMED_FILES_MAX)
  }
}
