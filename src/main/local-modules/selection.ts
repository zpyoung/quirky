import { isUtf8 } from 'node:buffer'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, matchesGlob, relative, resolve, sep } from 'node:path'
import { hasBinaryFileExtension } from '../../shared/binary-file-extensions'

const SOURCE_TREES = ['src/renderer/src', 'src/shared', 'src/main']
const MAX_SELECTORS = 64
const MAX_SCAN_ENTRIES = 50_000
const MAX_FILES = 4_096
const MAX_FILE_BYTES = 16 * 1024 * 1024
const MAX_TOTAL_BYTES = 64 * 1024 * 1024
const GLOB_MAGIC = /[?*[{]|[+!@]\(/u
const UNSAFE_PATH_CHARACTERS = /[:\\\p{Cc}]/u
const LOCAL_READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

type Identity = Readonly<{ dev: string; ino: string }>
type Root = Readonly<{ root: string; rootIdentity: Identity }>
type Pattern = Readonly<{ kind: 'file' | 'directory' | 'glob'; value: string }>
type SourceFile = Readonly<{ id: string; bytes: number; identity: Identity }>
type Scope = Root & Readonly<{ patterns: readonly Pattern[] }>

export type LocalModuleSelection = Scope & Readonly<{ files: readonly SourceFile[] }>

export type SelectionRequest = {
  cwd: string
  root?: string
  selectors: readonly string[]
  hostId?: string
}

async function statIfPresent(path: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

function identity(stats: BigIntStats): Identity {
  return { dev: stats.dev.toString(), ino: stats.ino.toString() }
}

function sameIdentity(stats: BigIntStats, expected: Identity): boolean {
  return stats.dev.toString() === expected.dev && stats.ino.toString() === expected.ino
}

function checkLocalPath(path: string): void {
  if (path.startsWith('//') || UNSAFE_PATH_CHARACTERS.test(path)) {
    throw new Error('Local module paths must refer to a native local folder.')
  }
}

async function enclosingRoot(cwd: string): Promise<string> {
  let folderRoot: string | undefined
  for (let current = cwd; ; current = dirname(current)) {
    // A linked Git worktree has a regular .git file. Its contents are not needed.
    const git = await statIfPresent(join(current, '.git'))
    if (git?.isDirectory() || git?.isFile()) {
      return current
    }
    const src = join(current, 'src')
    if (!folderRoot && (await statIfPresent(src))?.isDirectory()) {
      if (
        (await statIfPresent(join(src, 'shared')))?.isDirectory() ||
        (await statIfPresent(join(src, 'main')))?.isDirectory() ||
        ((await statIfPresent(join(src, 'renderer')))?.isDirectory() &&
          (await statIfPresent(join(src, 'renderer', 'src')))?.isDirectory())
      ) {
        folderRoot = current
      }
    }
    if (dirname(current) === current) {
      return folderRoot ?? cwd
    }
  }
}

async function verifyRoot(root: Root): Promise<void> {
  const stats = await statIfPresent(root.root)
  if (
    !stats?.isDirectory() ||
    !sameIdentity(stats, root.rootIdentity) ||
    (await realpath(root.root)) !== root.root
  ) {
    throw new Error(`Local module root disappeared or changed identity: ${root.root}`)
  }
}

function inside(id: string, directory: string): boolean {
  return id === directory || id.startsWith(`${directory}/`)
}

function safeSegment(segment: string): boolean {
  const lower = segment.toLowerCase()
  return (
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    lower !== '.git' &&
    lower !== 'node_modules' &&
    !UNSAFE_PATH_CHARACTERS.test(segment)
  )
}

function globRoots(value: string): string[] {
  const parts = value.split('/')
  const prefix = parts
    .slice(
      0,
      parts.findIndex((part) => GLOB_MAGIC.test(part))
    )
    .join('/')
  return SOURCE_TREES.flatMap((tree) => {
    if (inside(prefix, tree)) {
      return [prefix]
    }
    return prefix === '' || inside(tree, prefix) ? [tree] : []
  })
}

async function checkedEntry(root: Root, id: string): Promise<BigIntStats | undefined> {
  const parts = id.split('/')
  if (!SOURCE_TREES.some((tree) => inside(id, tree)) || !parts.every(safeSegment)) {
    throw new Error(`Outside the local module source trees: ${id}`)
  }
  let path = root.root
  let stats: BigIntStats | undefined
  for (const [index, part] of parts.entries()) {
    path = join(path, part)
    stats = await statIfPresent(path)
    if (!stats) {
      return undefined
    }
    if (stats.isSymbolicLink() || stats.dev.toString() !== root.rootIdentity.dev) {
      throw new Error(`Local module path crosses a symlink or device: ${id}`)
    }
    if (index + 1 < parts.length && !stats.isDirectory()) {
      return undefined
    }
  }
  await checkCanonical(root, id)
  return stats
}

async function checkCanonical(root: Root, id: string): Promise<void> {
  const path = join(root.root, id)
  if ((await realpath(path)) !== path) {
    throw new Error(`Local module path is not canonical: ${id}`)
  }
}

async function normalizePattern(root: Root, base: string, selector: string): Promise<Pattern> {
  const quote = selector[0]
  const value =
    (quote === '"' || quote === "'") && selector.endsWith(quote) && selector.length > 1
      ? selector.slice(1, -1)
      : selector
  if (!value || value.length > 512 || isAbsolute(value)) {
    throw new Error(`Expected a relative local module selection: ${selector}`)
  }
  const parts = value.split('/').filter((part) => part !== '' && part !== '.')
  if (!parts.every(safeSegment)) {
    throw new Error(`Expected a relative local module selection: ${selector}`)
  }
  const directory = value.endsWith('/')
  const baseParts = base ? base.split(sep) : []
  const id = baseParts.concat(parts).join('/')
  if (parts.some((part) => GLOB_MAGIC.test(part))) {
    // Bound brace expansion before handing request text to Node's matcher.
    if (
      baseParts.some((part) => GLOB_MAGIC.test(part)) ||
      /\{[^{}]*\.\.[^{}]*\}/u.test(id) ||
      id.split('{').length > 4 ||
      id.split(',').length > 17 ||
      globRoots(id).length === 0
    ) {
      throw new Error(`Local module glob is too complex or outside the source trees: ${selector}`)
    }
    return { kind: 'glob', value: directory ? `${id}/**` : id }
  }
  const existing = await checkedEntry(root, id)
  if (existing && !existing.isDirectory() && !existing.isFile()) {
    throw new Error(`Local module selection is not a regular file or directory: ${id}`)
  }
  if (directory && existing?.isFile()) {
    throw new Error(`Local module selection is not a directory: ${id}`)
  }
  return {
    kind: existing?.isDirectory() || directory || SOURCE_TREES.includes(id) ? 'directory' : 'file',
    value: id
  }
}

/** Resolve the local root and preview IDs using metadata only. No source file is opened. */
export async function resolveSelection(request: SelectionRequest): Promise<LocalModuleSelection> {
  if (request.hostId !== undefined && request.hostId !== 'local') {
    throw new Error('Local modules cannot be attached from a remote host.')
  }
  checkLocalPath(request.cwd)
  if (request.root !== undefined) {
    checkLocalPath(request.root)
  }
  if (
    !isAbsolute(request.cwd) ||
    request.selectors.length === 0 ||
    request.selectors.length > MAX_SELECTORS
  ) {
    throw new Error(
      'Local modules need an absolute working folder and a bounded, non-empty selection.'
    )
  }
  const cwd = await realpath(request.cwd)
  checkLocalPath(cwd)
  if (!(await lstat(cwd)).isDirectory()) {
    throw new Error(`Local module working folder is not a directory: ${cwd}`)
  }
  const root =
    request.root === undefined
      ? await enclosingRoot(cwd)
      : await realpath(resolve(cwd, request.root))
  checkLocalPath(root)
  const stats = await lstat(root, { bigint: true })
  if (!stats.isDirectory()) {
    throw new Error(`Local module root is not a directory: ${root}`)
  }
  const approvedRoot = { root, rootIdentity: identity(stats) }
  const base = request.root === undefined ? relative(root, cwd) : ''
  const patterns = new Map<string, Pattern>()
  for (const selector of request.selectors) {
    const pattern = await normalizePattern(approvedRoot, base, selector)
    patterns.set(`${pattern.kind}:${pattern.value}`, pattern)
  }
  return rescan({ ...approvedRoot, patterns: [...patterns.values()] })
}

/** Refresh the matched IDs without widening the original file, directory, or glob grants. */
export async function rescan(scope: Scope): Promise<LocalModuleSelection> {
  await verifyRoot(scope)
  const files = new Map<string, SourceFile>()
  let scanned = 0
  let totalBytes = 0

  function addFile(id: string, stats: BigIntStats): void {
    if (files.has(id)) {
      return
    }
    if (stats.nlink !== 1n) {
      throw new Error(`Local module source must not be hard-linked: ${id}`)
    }
    const bytes = Number(stats.size)
    totalBytes += bytes
    if (files.size >= MAX_FILES || bytes > MAX_FILE_BYTES || totalBytes > MAX_TOTAL_BYTES) {
      throw new Error(`Local module selection exceeds its file count or byte limit: ${id}`)
    }
    files.set(id, { id, bytes, identity: identity(stats) })
  }

  async function walk(id: string, glob?: string, depth = 0): Promise<void> {
    if (depth === 64) {
      throw new Error(`Local module selection exceeds its directory depth limit: ${id}`)
    }
    const directory = await opendir(join(scope.root, id))
    for await (const entry of directory) {
      if (++scanned > MAX_SCAN_ENTRIES) {
        throw new Error('Local module selection exceeds its directory scan limit.')
      }
      if (!safeSegment(entry.name)) {
        continue
      }
      const child = `${id}/${entry.name}`
      if (!entry.isDirectory() && !(entry.isFile() && (!glob || matchesGlob(child, glob)))) {
        continue
      }
      const stats = await statIfPresent(join(scope.root, child))
      if (!stats || stats.isSymbolicLink() || stats.dev.toString() !== scope.rootIdentity.dev) {
        continue
      }
      await checkCanonical(scope, child)
      if (entry.isDirectory() && stats.isDirectory()) {
        await walk(child, glob, depth + 1)
      } else if (entry.isFile() && stats.isFile()) {
        addFile(child, stats)
      }
    }
  }

  for (const pattern of scope.patterns) {
    if (pattern.kind === 'glob') {
      for (const start of globRoots(pattern.value)) {
        if ((await checkedEntry(scope, start))?.isDirectory()) {
          await walk(start, pattern.value)
        }
      }
    } else {
      const stats = await checkedEntry(scope, pattern.value)
      if (pattern.kind === 'directory' && stats?.isDirectory()) {
        await walk(pattern.value)
      } else if (pattern.kind === 'file' && stats?.isFile()) {
        addFile(pattern.value, stats)
      }
    }
  }
  await verifyRoot(scope)
  return {
    root: scope.root,
    rootIdentity: scope.rootIdentity,
    patterns: scope.patterns,
    files: [...files.values()].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0
    )
  }
}

function verifyFile(file: SourceFile, stats: BigIntStats | undefined): void {
  if (
    !stats?.isFile() ||
    stats.nlink !== 1n ||
    !sameIdentity(stats, file.identity) ||
    Number(stats.size) !== file.bytes
  ) {
    throw new Error(`Local module source disappeared or changed identity or size: ${file.id}`)
  }
}

/** Read a granted scan, never a fresh list of paths. Binary assets use base64. */
export async function readSources(
  selection: LocalModuleSelection
): Promise<Record<string, string>> {
  await verifyRoot(selection)
  if (selection.files.length > MAX_FILES) {
    throw new Error('Local module selection exceeds its file count limit.')
  }
  const sources: Record<string, string> = {}
  let totalBytes = 0
  for (const file of selection.files) {
    totalBytes += file.bytes
    if (file.bytes > MAX_FILE_BYTES || totalBytes > MAX_TOTAL_BYTES) {
      throw new Error('Local module selection exceeds its byte limit.')
    }
    verifyFile(file, await checkedEntry(selection, file.id))
    const path = join(selection.root, file.id)
    const handle = await open(path, LOCAL_READ_FLAGS)
    try {
      const before = await handle.stat({ bigint: true })
      verifyFile(file, before)
      await checkCanonical(selection, file.id)
      const buffer = Buffer.allocUnsafe(file.bytes)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
        if (bytesRead === 0) {
          throw new Error(`Local module source changed while reading: ${file.id}`)
        }
        offset += bytesRead
      }
      const after = await handle.stat({ bigint: true })
      verifyFile(file, after)
      if (before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
        throw new Error(`Local module source changed while reading: ${file.id}`)
      }
      verifyFile(file, await statIfPresent(path))
      await checkCanonical(selection, file.id)
      // The source map has no encoding tag, so encoding must follow the file ID.
      if (hasBinaryFileExtension(file.id)) {
        sources[file.id] = buffer.toString('base64')
      } else {
        if (!isUtf8(buffer) || buffer.includes(0)) {
          throw new Error(`Local module source must be UTF-8 text without NUL bytes: ${file.id}`)
        }
        sources[file.id] = buffer.toString('utf8')
      }
    } finally {
      await handle.close()
    }
  }
  await verifyRoot(selection)
  return sources
}
