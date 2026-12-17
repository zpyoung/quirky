import { isUtf8 } from 'node:buffer'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, matchesGlob, relative, resolve, sep } from 'node:path'
import { hasBinaryFileExtension } from '../../shared/binary-file-extensions'
import { IMAGE_FILE_EXTENSIONS } from '../../shared/image-file-extensions'
import {
  checkLocalPath,
  GLOB_MAGIC,
  globRoots,
  inside,
  safeSegment,
  SOURCE_TREES
} from './selection-path'

const MAX_SELECTORS = 64
const MAX_SCAN_ENTRIES = 50_000
const MAX_FILES = 4_096
const MAX_FILE_BYTES = 16 * 1024 * 1024
const MAX_TOTAL_BYTES = 64 * 1024 * 1024
const LOCAL_READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

type Identity = Readonly<{ dev: string; ino: string }>
type Root = Readonly<{
  root: string
  rootIdentity: Identity
  installedResourceIds?: ReadonlySet<string>
}>
type Pattern = Readonly<{ kind: 'file' | 'directory' | 'glob'; value: string }>
type SourceFile = Readonly<{ id: string; bytes: number; identity: Identity; stamp: string }>
type Scope = Root & Readonly<{ patterns: readonly Pattern[] }>

export type LocalModuleSelection = Scope & Readonly<{ files: readonly SourceFile[] }>

export type SelectionRequest = {
  cwd: string
  root?: string
  selectors: readonly string[]
  hostId?: string
  installedResourceIds?: ReadonlySet<string>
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

export class LocalModuleRootLostError extends Error {
  constructor(root: string, cause?: unknown) {
    super(
      cause instanceof Error
        ? `Cannot use local module root ${root}: ${cause.message}`
        : `Local module root disappeared or changed identity: ${root}`,
      { cause }
    )
    this.name = 'LocalModuleRootLostError'
  }
}

export async function verifyLocalModuleRoot(root: Root): Promise<void> {
  try {
    const stats = await statIfPresent(root.root)
    if (
      stats?.isDirectory() &&
      sameIdentity(stats, root.rootIdentity) &&
      (await realpath(root.root)) === root.root
    ) {
      return
    }
  } catch (error) {
    throw new LocalModuleRootLostError(root.root, error)
  }
  throw new LocalModuleRootLostError(root.root)
}

export function isLocalModuleResourceAsset(id: string): boolean {
  return (
    id.startsWith('resources/') &&
    !id.includes('?') &&
    IMAGE_FILE_EXTENSIONS.includes(extname(id).toLowerCase()) &&
    id.split('/').every(safeSegment)
  )
}

function resourcePathKind(root: Root, id: string): 'file' | 'directory' | undefined {
  const installed = root.installedResourceIds
  if (!installed || !inside(id, 'resources')) {
    return undefined
  }
  if (installed.has(id) && isLocalModuleResourceAsset(id)) {
    return 'file'
  }
  for (const asset of installed) {
    if (asset.startsWith(`${id}/`) && isLocalModuleResourceAsset(asset)) {
      return 'directory'
    }
  }
  return undefined
}

function* selectedResources(
  scope: Pick<Scope, 'patterns' | 'installedResourceIds'>
): Generator<string, void> {
  if (!scope.installedResourceIds) {
    return
  }
  for (const id of scope.installedResourceIds) {
    if (
      isLocalModuleResourceAsset(id) &&
      scope.patterns.some(({ kind, value }) => {
        if (kind === 'glob') {
          return matchesGlob(id, value)
        }
        return kind === 'file' ? id === value : inside(id, value)
      })
    ) {
      yield id
    }
  }
}

export function createSelectionPathMatcher(
  scope: Pick<Scope, 'patterns' | 'installedResourceIds'>
) {
  const scopes = scope.patterns.map((pattern) => ({
    ...pattern,
    starts: pattern.kind === 'glob' ? globRoots(pattern.value) : []
  }))
  const resources = new Set(selectedResources(scope))
  const resourceParents = new Set<string>()
  for (const id of resources) {
    for (let parent = dirname(id); parent !== '.'; parent = dirname(parent)) {
      resourceParents.add(parent)
    }
  }
  return (id: string): 'selected' | 'ancestor' | undefined => {
    if (inside(id, 'resources')) {
      return resources.has(id) ? 'selected' : resourceParents.has(id) ? 'ancestor' : undefined
    }
    if (!id.split('/').every(safeSegment)) {
      return undefined
    }
    let ancestor = false
    for (const { kind, value, starts } of scopes) {
      if (kind === 'glob') {
        for (const start of starts) {
          if (inside(id, start)) {
            if (matchesGlob(id, value)) {
              return 'selected'
            }
            ancestor = true
          } else if (inside(start, id)) {
            ancestor = true
          }
        }
      } else if (id === value || (kind === 'directory' && inside(id, value))) {
        return 'selected'
      } else if (inside(value, id)) {
        ancestor = true
      }
    }
    return ancestor ? 'ancestor' : undefined
  }
}

async function checkedEntry(root: Root, id: string): Promise<BigIntStats | undefined> {
  const parts = id.split('/')
  if (
    (!SOURCE_TREES.some((tree) => inside(id, tree)) && !resourcePathKind(root, id)) ||
    !parts.every(safeSegment)
  ) {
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
      id.split(',').length > 17
    ) {
      throw new Error(`Local module glob is too complex or outside the source trees: ${selector}`)
    }
    const pattern: Pattern = { kind: 'glob', value: directory ? `${id}/**` : id }
    if (
      globRoots(pattern.value).length === 0 &&
      selectedResources({
        patterns: [pattern],
        installedResourceIds: root.installedResourceIds
      }).next().done
    ) {
      throw new Error(`Local module glob is outside the source trees: ${selector}`)
    }
    return pattern
  }
  const existing = await checkedEntry(root, id)
  const resourceKind = resourcePathKind(root, id)
  if (resourceKind) {
    if (
      (directory && resourceKind === 'file') ||
      (existing && (resourceKind === 'file' ? !existing.isFile() : !existing.isDirectory()))
    ) {
      throw new Error(`Invalid installed local module resource selection: ${id}`)
    }
    return { kind: resourceKind, value: id }
  }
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

export async function resolveLocalModuleRoot(
  workingDirectory: string,
  explicitRoot?: string
): Promise<Root & { base: string }> {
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
    rootIdentity: identity(stats),
    base: explicitRoot === undefined ? relative(root, cwd) : ''
  }
}

/** Resolve the local root and preview IDs using metadata only. No source file is opened. */
export async function resolveSelection(request: SelectionRequest): Promise<LocalModuleSelection> {
  if (request.hostId !== undefined && request.hostId !== 'local') {
    throw new Error('Local modules cannot be attached from a remote host.')
  }
  if (request.selectors.length === 0 || request.selectors.length > MAX_SELECTORS) {
    throw new Error('Local modules need a bounded, non-empty selection.')
  }
  const { root, rootIdentity, base } = await resolveLocalModuleRoot(request.cwd, request.root)
  const approvedRoot = { root, rootIdentity, installedResourceIds: request.installedResourceIds }
  const patterns = new Map<string, Pattern>()
  for (const selector of request.selectors) {
    const pattern = await normalizePattern(approvedRoot, base, selector)
    patterns.set(`${pattern.kind}:${pattern.value}`, pattern)
  }
  return rescan({ ...approvedRoot, patterns: [...patterns.values()] })
}

/** Refresh the matched IDs without widening the original file, directory, or glob grants. */
export async function rescan(scope: Scope): Promise<LocalModuleSelection> {
  await verifyLocalModuleRoot(scope)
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
    files.set(id, {
      id,
      bytes,
      identity: identity(stats),
      stamp: `${stats.mtimeNs}:${stats.ctimeNs}`
    })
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
    } else if (!inside(pattern.value, 'resources')) {
      const stats = await checkedEntry(scope, pattern.value)
      if (pattern.kind === 'directory' && stats?.isDirectory()) {
        await walk(pattern.value)
      } else if (pattern.kind === 'file' && stats?.isFile()) {
        addFile(pattern.value, stats)
      }
    }
  }
  for (const id of selectedResources(scope)) {
    const stats = await checkedEntry(scope, id)
    if (stats?.isFile()) {
      addFile(id, stats)
    }
  }
  await verifyLocalModuleRoot(scope)
  return {
    root: scope.root,
    rootIdentity: scope.rootIdentity,
    installedResourceIds: scope.installedResourceIds,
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
  if (file.stamp !== `${stats.mtimeNs}:${stats.ctimeNs}`) {
    throw new Error(`Local module source changed since the selection scan: ${file.id}`)
  }
}

/** Read a granted scan, never a fresh list of paths. Binary assets use base64. */
export async function readSources(
  selection: LocalModuleSelection
): Promise<Record<string, string>> {
  await verifyLocalModuleRoot(selection)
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
      verifyFile(file, await handle.stat({ bigint: true }))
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
      verifyFile(file, await handle.stat({ bigint: true }))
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
  await verifyLocalModuleRoot(selection)
  return sources
}
