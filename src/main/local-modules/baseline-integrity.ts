import type { Stats } from 'node:fs'
import { lstat, readdir, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import type { IsolatedBuildBaselineState } from './isolated-build'

const GIT_READ_TIMEOUT_MS = 30_000
const GIT_READ_MAX_BYTES = 64 * 1024 * 1024
const HASH_BATCH_SIZE = 500
const BUILD_CONTROL_DIRECTORIES = ['config', 'scripts']
const BUILD_CONTROL_ROOT_FILES = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc']
const MODE_SYMLINK = '120000'
const MODE_GITLINK = '160000'
const MODE_EXECUTABLE = '100755'
const MODE_REGULAR = '100644'

// each override stops a repo-configured program (hooks, fsmonitor, attribute drivers) from running
export const SAFE_GIT_ARGS = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.attributesFile=/dev/null',
  '--no-optional-locks'
] as const

type TreeEntry = { mode: string; blob: string; path: string }

async function runGit(
  checkout: string,
  args: readonly string[],
  input?: string
): Promise<string | undefined> {
  const result = await runProcess({
    program: 'git',
    args: [...SAFE_GIT_ARGS, ...args],
    cwd: checkout,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1' },
    timeoutMs: GIT_READ_TIMEOUT_MS,
    maxOutputBytes: GIT_READ_MAX_BYTES,
    ...(input === undefined ? {} : { input })
  })
  return result.code === 0 && !result.timedOut && !result.outputTruncated
    ? result.stdout
    : undefined
}

function parseTree(listing: string): TreeEntry[] | undefined {
  const entries: TreeEntry[] = []
  for (const record of listing.split('\0')) {
    if (record === '') {
      continue
    }
    const match = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]+)$/u.exec(record)
    if (!match) {
      return undefined
    }
    entries.push({ mode: match[1], blob: match[2], path: match[3] })
  }
  return entries
}

/** Blob ids git computes for the given on-disk files, raw: no filters, no attributes. */
async function hashFiles(
  checkout: string,
  paths: readonly string[]
): Promise<Map<string, string> | undefined> {
  const hashes = new Map<string, string>()
  for (let start = 0; start < paths.length; start += HASH_BATCH_SIZE) {
    const batch = paths.slice(start, start + HASH_BATCH_SIZE)
    const output = await runGit(
      checkout,
      ['hash-object', '--no-filters', '--stdin-paths'],
      `${batch.join('\n')}\n`
    )
    const lines = output?.split('\n').filter((line) => line !== '')
    if (lines?.length !== batch.length) {
      return undefined
    }
    batch.forEach((path, index) => hashes.set(path, lines[index]))
  }
  return hashes
}

/** Stdin-paths reads one path per line and unquotes lines that start with a quote. */
function isAmbiguousStdinPath(path: string): boolean {
  return path.includes('\n') || path.includes('\r') || path.startsWith('"')
}

async function walkFiles(root: string, relative: string, found: string[]): Promise<void> {
  const entries = await readdir(join(root, relative), { withFileTypes: true })
  for (const entry of entries) {
    const child = `${relative}/${entry.name}`
    if (entry.isDirectory()) {
      await walkFiles(root, child, found)
    } else {
      found.push(child)
    }
  }
}

/** Every non-directory under the build-control locations, found by walking the filesystem. */
async function listBuildControlFiles(checkout: string, dirty: Set<string>): Promise<string[]> {
  const found: string[] = []
  for (const directory of BUILD_CONTROL_DIRECTORIES) {
    try {
      const info = await lstat(join(checkout, directory))
      if (info.isDirectory()) {
        await walkFiles(checkout, directory, found)
      } else {
        dirty.add(`${directory}/`)
      }
    } catch {
      // a missing build-control directory has nothing to run
    }
  }
  for (const file of BUILD_CONTROL_ROOT_FILES) {
    if (
      await lstat(join(checkout, file)).then(
        () => true,
        () => false
      )
    ) {
      found.push(file)
    }
  }
  return found
}

/**
 * HEAD and every path whose bytes differ from HEAD's tree, plus untracked files in build-control
 * locations. Content is compared against git objects directly, so index flags such as
 * assume-unchanged or skip-worktree and repo-configured filters cannot hide a change.
 * Undefined when the folder is not a readable Git checkout.
 */
export async function readGitBaselineState(
  checkout: string
): Promise<IsolatedBuildBaselineState | undefined> {
  const head = (await runGit(checkout, ['rev-parse', 'HEAD']))?.trim()
  if (!head) {
    return undefined
  }
  const listing = await runGit(checkout, ['ls-tree', '-r', '-z', '--full-tree', head])
  const tree = listing === undefined ? undefined : parseTree(listing)
  if (!tree) {
    return undefined
  }
  const dirty = new Set<string>()
  const tracked = new Set(tree.map((entry) => entry.path))
  const toHash: TreeEntry[] = []
  for (const entry of tree) {
    if (entry.mode === MODE_GITLINK) {
      continue
    }
    let info: Stats
    try {
      info = await lstat(join(checkout, entry.path))
    } catch {
      dirty.add(entry.path)
      continue
    }
    if (entry.mode === MODE_SYMLINK) {
      const target = info.isSymbolicLink()
        ? await readlink(join(checkout, entry.path)).catch(() => undefined)
        : undefined
      // the link text, not the file it points at, is what the commit records
      const hashed =
        target === undefined
          ? undefined
          : await runGit(checkout, ['hash-object', '--no-filters', '--stdin'], target)
      if (hashed?.trim() !== entry.blob) {
        dirty.add(entry.path)
      }
      continue
    }
    const expectedMode = info.mode & 0o100 ? MODE_EXECUTABLE : MODE_REGULAR
    if (!info.isFile() || expectedMode !== entry.mode || isAmbiguousStdinPath(entry.path)) {
      dirty.add(entry.path)
      continue
    }
    toHash.push(entry)
  }
  const hashes = await hashFiles(
    checkout,
    toHash.map((entry) => entry.path)
  )
  if (!hashes) {
    return undefined
  }
  for (const entry of toHash) {
    if (hashes.get(entry.path) !== entry.blob) {
      dirty.add(entry.path)
    }
  }

  const untracked = await runGit(checkout, [
    'ls-files',
    '--others',
    '-z',
    '--',
    ...BUILD_CONTROL_DIRECTORIES,
    ...BUILD_CONTROL_ROOT_FILES
  ])
  if (untracked === undefined) {
    return undefined
  }
  for (const path of untracked.split('\0')) {
    if (path !== '') {
      dirty.add(path)
    }
  }
  // ls-files honors excludes, so ignored files are only caught by walking the directories
  for (const path of await listBuildControlFiles(checkout, dirty)) {
    if (!tracked.has(path)) {
      dirty.add(path)
    }
  }
  return { head, dirtyPaths: [...dirty] }
}
