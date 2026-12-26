// The files a person named in their messages, each at the contents they approved.

import { createHash } from 'node:crypto'
import { realpath, type FileHandle } from 'node:fs/promises'
import { basename, isAbsolute, resolve } from 'node:path'
import { hasBinaryFileExtension } from '../../../shared/binary-file-extensions'
import { relativePathInsideRoot } from '../../../shared/cross-platform-path'
import { detectLanguage } from '../../../shared/editor-language/editor-language-detect'
import { isKnownExtensionlessFilename } from '../../../shared/extensionless-filenames'
import { FILE_MENTION, mentionedPath } from '../../../shared/file-mention-text'
import {
  FileTooLargeError,
  NOT_A_REGULAR_FILE_MESSAGE,
  openLocalRegularFile,
  readLocalFileBounded
} from '../../ipc/filesystem/local-regular-file-read'
import type { ApprovedFile } from './fresh-start-records'

const NAMED_FILES_MAX = 20
const FILE_BYTES_MAX = 5 * 1024 * 1024

export type FileNow = { digest: string } | { problem: 'missing' | 'not_a_file' | 'too_large' }

/** What a path holds now. */
export async function fileNow(directory: string, path: string): Promise<FileNow> {
  let handle: FileHandle | undefined
  try {
    const file = await openLocalRegularFile(resolve(directory, path))
    ;({ handle } = file)
    const bytes = await readLocalFileBounded(handle, FILE_BYTES_MAX, file.stats.size)
    return { digest: createHash('sha256').update(bytes).digest('hex') }
  } catch (error) {
    if (error instanceof FileTooLargeError) {
      return { problem: 'too_large' }
    }
    const isOther = error instanceof Error && error.message === NOT_A_REGULAR_FILE_MESSAGE
    return { problem: isOther ? 'not_a_file' : 'missing' }
  } finally {
    await handle?.close()
  }
}

/** What each path holds now. */
export async function filesAt(
  directory: string,
  paths: readonly string[]
): Promise<Map<string, FileNow>> {
  return new Map(
    await Promise.all(
      [...new Set(paths)].map(async (path) => [path, await fileNow(directory, path)] as const)
    )
  )
}

type NamedPath = {
  path: string
  /** It can only be a file, so one that isn't there is missing. */
  isFile: boolean
}

const PLAIN_TEXT_FILE = /\.(?:diff|lock|log|patch|rst|txt)$/i
const hasFileName = (path: string): boolean =>
  detectLanguage(path) !== 'plaintext' ||
  hasBinaryFileExtension(path) ||
  PLAIN_TEXT_FILE.test(path) ||
  isKnownExtensionlessFilename(basename(path))

const MENTION = new RegExp(`(?<=^|[\\s(])(?:@'([^'\\n]+)'|${FILE_MENTION})`, 'g')
const withoutPlace = (path: string): string =>
  path.replace(/[.,;:!?)\]"'`]+$/, '').replace(/:\d+(?:[:-]\d+)?$/, '')

/** `@path`, and what stands in backticks. A team, a package or a peer reads the same as a path
 *  there, so whether it is a file is asked afterwards. */
function pathsIn(text: string): NamedPath[] {
  const mentions = [...text.matchAll(MENTION)].map(
    ([, singleQuoted, quoted, bare = '']): NamedPath => {
      const whole = singleQuoted ?? mentionedPath(quoted, undefined)
      const path = whole ?? withoutPlace(bare.replace(/^["']/, ''))
      return { path, isFile: whole !== undefined || hasFileName(path) }
    }
  )
  const inBackticks = [...text.matchAll(/`([^`\n]{1,400})`/g)].map(([, code = '']): NamedPath => {
    const path = withoutPlace(code)
    return {
      path,
      isFile: /^[^@\s*?{}<>$:][^\s*?{}<>$:]*\/[^\s*?{}<>$:]+$/.test(path) && hasFileName(path)
    }
  })
  return [...mentions, ...inBackticks].filter(({ path }) => path !== '')
}

type FoundPath = { inside: string } | 'outside' | 'missing'

async function findIn(root: string, path: string): Promise<FoundPath> {
  const real = await realpath(resolve(root, path)).catch(() => null)
  if (real === null) {
    return 'missing'
  }
  const inside = relativePathInsideRoot(root, real)
  return inside ? { inside } : 'outside'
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
  for (const { path, isFile } of texts.toReversed().flatMap(pathsIn)) {
    const found = await findIn(root, path)
    if (typeof found === 'object') {
      await add(found.inside)
    } else if (found === 'missing' && isFile && !path.startsWith('~')) {
      const below = relativePathInsideRoot(directory, resolve(directory, path))
      if (below) {
        missing.add(below)
      }
    }
  }
  return {
    files: [...files].map(([path, digest]) => ({ path, digest })),
    missing: [...missing].slice(0, NAMED_FILES_MAX)
  }
}

/** Looks again for files that weren't there: those that are by now, as they are, and the rest. An
 *  absolute path is an attachment, since what only a text names is kept relative. */
export async function filesFoundAgain(
  missing: readonly string[],
  directory: string
): Promise<{ files: ApprovedFile[]; missing: string[] }> {
  const root = await realpath(directory)
  const files: ApprovedFile[] = []
  const stillMissing: string[] = []
  for (const path of missing) {
    const found = isAbsolute(path) ? { inside: path } : await findIn(root, path)
    const now = typeof found === 'object' ? await fileNow(root, found.inside) : null
    if (typeof found === 'object' && now && 'digest' in now) {
      files.push({ path: found.inside, digest: now.digest })
    } else {
      stillMissing.push(path)
    }
  }
  return { files, missing: stillMissing }
}
