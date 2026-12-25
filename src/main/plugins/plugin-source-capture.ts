import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { isUtf8 } from 'node:buffer'
import { join } from 'node:path'
import { isBinaryBuffer } from '../../shared/binary-buffer'
import { mapWithConcurrency } from '../../shared/map-with-concurrency'
import {
  SOURCE_SNAPSHOT_LIMITS,
  type SourceCoverage,
  type SourceOmission,
  type SourceSnapshotOpenRequest
} from '../../shared/plugins/source-snapshots'
import {
  isSameContainedSource,
  readContainedSource,
  sourceDirectoryCheck
} from './contained-source-file'
import {
  findGitObjects,
  readGitBlobs,
  sourceBaseCommit,
  sourceHeadCommit
} from './source-git-objects'
import type { PinnedSourceTree } from './pinned-source-trees'
import { exclusionByName } from './source-path-exclusion'
import { sourceLineCount } from './source-text-range'
import {
  listCommittedSources,
  listWorkingSources,
  type ListedSource
} from './source-workspace-listing'

const READ_CONCURRENCY = 8
const ADMISSION_INTERVAL = 64
const INCOMPLETE: readonly SourceOmission[] = ['changed', 'unreadable', 'unavailable', 'limit']

type SourceContent =
  | { kind: 'disk' }
  | { kind: 'blob'; oid: string }
  | { kind: 'memory'; bytes: Buffer }

export type CapturedSource = {
  relativePath: string
  contentDigest: string
  bytes: number
  lines: number
  overlayVersion?: string
  content: SourceContent
}

export type SourceCapture = {
  kind: 'git' | 'folder'
  root: string
  rootIdentity: string
  /** Where Git finds the captured blobs: the root, or a repository inside it. */
  blobRoot: string
  tree: SourceSnapshotOpenRequest['tree']
  headCommit: string | null
  baseCommit: string | null
  manifestDigest: string
  files: CapturedSource[]
  /** Paths the caller asked for that no longer hold what it expected. */
  changed: ReadonlySet<string>
  coverage: SourceCoverage
}

export class SourceUnavailable extends Error {
  constructor(
    readonly reason: 'git_unreadable' | 'no_revisions' | 'base_unavailable' | 'pin_unavailable'
  ) {
    super(reason)
  }
}

export type CaptureContext = {
  signal: AbortSignal
  /** Aborts `signal` and throws once the plugin, its command or its approval is gone. */
  admit: () => void
}

class CoverageTally {
  private readonly omitted: Record<SourceOmission, number> = {
    secret: 0,
    generated: 0,
    binary: 0,
    oversized: 0,
    link: 0,
    unsupported: 0,
    unavailable: 0,
    changed: 0,
    unreadable: 0,
    limit: 0
  }

  omit(reason: SourceOmission, count = 1): void {
    this.omitted[reason] += count
  }

  summarize(files: readonly CapturedSource[], selected: SelectedFiles | null): SourceCoverage {
    const captured = new Set(files.map((file) => file.relativePath))
    const incomplete =
      INCOMPLETE.some((reason) => this.omitted[reason] > 0) ||
      selected?.some((file) => !captured.has(file.relativePath))
    return {
      state: incomplete ? 'incomplete' : 'complete',
      files: files.length,
      bytes: files.reduce((total, file) => total + file.bytes, 0),
      omitted: { ...this.omitted }
    }
  }
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function describe(
  relativePath: string,
  bytes: Buffer,
  content: SourceContent
): CapturedSource | SourceOmission {
  if (bytes.length > SOURCE_SNAPSHOT_LIMITS.fileBytes) {
    return 'oversized'
  }
  if (isBinaryBuffer(bytes) || !isUtf8(bytes)) {
    return 'binary'
  }
  return {
    relativePath,
    contentDigest: sha256(bytes),
    bytes: bytes.length,
    lines: sourceLineCount(bytes),
    content
  }
}

// An unsaved buffer keeps its version in the digest, so it never passes for the saved file.
function manifestDigest(files: readonly CapturedSource[]): string {
  const hash = createHash('sha256').update('quirky.source-manifest.1\0')
  for (const { relativePath, contentDigest, overlayVersion } of files) {
    hash.update(`${relativePath}\0${contentDigest}\0${overlayVersion ?? ''}\0`)
  }
  return hash.digest('hex')
}

/** Which folder stands at the workspace root, so a replaced one never answers for it. */
export async function sourceRootIdentity(root: string): Promise<string> {
  const stats = await lstat(root, { bigint: true })
  if (!stats.isDirectory()) {
    throw new Error('not_a_folder')
  }
  return `${stats.dev}:${stats.ino}`
}

/** Keeps files in path order up to the byte budget, so the same workspace is cut at the same place. */
function withinByteBudget(files: readonly CapturedSource[], tally: CoverageTally) {
  let total = 0
  const end = files.findIndex((file) => {
    total += file.bytes
    return total > SOURCE_SNAPSHOT_LIMITS.totalBytes
  })
  if (end === -1) {
    return [...files]
  }
  tally.omit('limit', files.length - end)
  return files.slice(0, end)
}

async function captureWorkingFiles(
  root: string,
  candidates: readonly ListedSource[],
  selected: boolean,
  tally: CoverageTally,
  { signal, admit }: CaptureContext
): Promise<CapturedSource[]> {
  const checkDirectory = sourceDirectoryCheck(root)
  let bytesRead = 0
  const reads = await mapWithConcurrency(
    candidates,
    READ_CONCURRENCY,
    async ({ relativePath }, index) => {
      signal.throwIfAborted()
      if (index % ADMISSION_INTERVAL === 0) {
        admit()
      }
      if (bytesRead > SOURCE_SNAPSHOT_LIMITS.totalBytes) {
        return { omitted: 'limit' as const }
      }
      const read = await readContainedSource(root, relativePath, checkDirectory, signal)
      if (read.kind !== 'file') {
        return { omitted: read.kind }
      }
      const file = describe(relativePath, read.bytes, { kind: 'disk' })
      if (typeof file === 'string') {
        return { omitted: file }
      }
      bytesRead += file.bytes
      return { file, signature: read.signature }
    }
  )
  const checkDirectoryAgain = sourceDirectoryCheck(root)
  const settled = await mapWithConcurrency(reads, READ_CONCURRENCY, async (read) => {
    signal.throwIfAborted()
    if (!read.file) {
      return read.omitted
    }
    const { file, signature } = read
    return (await isSameContainedSource(root, file.relativePath, signature, checkDirectoryAgain))
      ? file
      : 'changed'
  })
  const files: CapturedSource[] = []
  for (const result of settled) {
    if (typeof result !== 'string') {
      files.push(result)
    } else if (result !== 'absent') {
      tally.omit(result)
    } else if (selected) {
      // A deleted tracked file simply is not in the tree; a file asked for by name is missing.
      tally.omit('unavailable')
    }
  }
  return files
}

async function captureCommittedFiles(
  blobRoot: string,
  candidates: readonly ListedSource[],
  tally: CoverageTally,
  { signal, admit }: CaptureContext
): Promise<CapturedSource[]> {
  const pathsByOid = new Map<string, string[]>()
  const objects: { oid: string; bytes: number }[] = []
  let total = 0
  for (const [index, { relativePath, blob }] of candidates.entries()) {
    if (!blob) {
      continue
    }
    total += blob.bytes
    if (total > SOURCE_SNAPSHOT_LIMITS.totalBytes) {
      tally.omit('limit', candidates.length - index)
      break
    }
    const paths = pathsByOid.get(blob.oid)
    if (paths) {
      paths.push(relativePath)
    } else {
      pathsByOid.set(blob.oid, [relativePath])
      objects.push(blob)
    }
  }
  const files: CapturedSource[] = []
  for await (const blobs of readGitBlobs(blobRoot, objects, signal)) {
    admit()
    for (const [oid, bytes] of blobs) {
      for (const relativePath of pathsByOid.get(oid) ?? []) {
        const file = describe(relativePath, bytes, { kind: 'blob', oid })
        if (typeof file === 'string') {
          tally.omit(file)
        } else {
          files.push(file)
        }
      }
      pathsByOid.delete(oid)
    }
  }
  // Objects a partial clone never downloaded are reported, never fetched.
  for (const paths of pathsByOid.values()) {
    tally.omit('unreadable', paths.length)
  }
  return files
}

type SelectedFiles = Extract<SourceSnapshotOpenRequest['select'], { kind: 'files' }>['files']

function selectedFiles(request: SourceSnapshotOpenRequest): SelectedFiles | null {
  return request.select.kind === 'files' ? request.select.files : null
}

function withinSelection(
  { select }: SourceSnapshotOpenRequest,
  listed: readonly ListedSource[]
): readonly ListedSource[] {
  if (select.kind === 'files') {
    const wanted = new Set(select.files.map((file) => file.relativePath))
    return listed.filter((source) => wanted.has(source.relativePath))
  }
  const { within } = select
  if (!within) {
    return listed
  }
  // A folder left out whole also leaves out what was asked for inside it.
  return listed.filter(
    ({ relativePath, omitted }) =>
      relativePath === within ||
      relativePath.startsWith(`${within}/`) ||
      (omitted && (relativePath === '' || within.startsWith(`${relativePath}/`)))
  )
}

function chooseCandidates(
  request: SourceSnapshotOpenRequest,
  kind: 'git' | 'folder',
  listed: readonly ListedSource[],
  tally: CoverageTally
): ListedSource[] {
  const overlaid = new Set(request.overlays?.map((overlay) => overlay.relativePath))
  const scoped = withinSelection(request, listed)
  if (scoped.length === 0 && request.select.kind === 'tree' && request.select.within) {
    tally.omit('unavailable')
  }
  const found = new Set(scoped.map((source) => source.relativePath))
  for (const { relativePath } of selectedFiles(request) ?? []) {
    if (!found.has(relativePath) && !overlaid.has(relativePath)) {
      // Missing, ignored and inside a link all answer alike, so asking never confirms a file exists.
      tally.omit(exclusionByName(kind, relativePath) ?? 'unavailable')
    }
  }
  const readable: ListedSource[] = []
  for (const source of scoped) {
    if (overlaid.has(source.relativePath)) {
      continue
    }
    if (source.omitted) {
      tally.omit(source.omitted)
    } else if (readable.length >= SOURCE_SNAPSHOT_LIMITS.files) {
      tally.omit('limit')
    } else {
      readable.push(source)
    }
  }
  return readable
}

function captureOverlays(
  request: SourceSnapshotOpenRequest,
  kind: 'git' | 'folder',
  listed: readonly ListedSource[],
  tally: CoverageTally
): CapturedSource[] {
  const known = new Map(listed.map((source) => [source.relativePath, source]))
  return (request.overlays ?? []).flatMap(({ relativePath, version, content }) => {
    const bytes = Buffer.from(content, 'utf8')
    const saved = known.get(relativePath)
    const file =
      (saved ? saved.omitted : exclusionByName(kind, relativePath)) ??
      describe(relativePath, bytes, { kind: 'memory', bytes })
    if (typeof file === 'string') {
      tally.omit(file)
      return []
    }
    return [{ ...file, overlayVersion: version }]
  })
}

/** How many readable files came or went in the part of the workspace that was asked for. */
function listingDifference(
  request: SourceSnapshotOpenRequest,
  before: readonly ListedSource[],
  after: readonly ListedSource[]
): number {
  const readable = (listed: readonly ListedSource[]) =>
    new Set(
      withinSelection(request, listed)
        .filter((source) => !source.omitted)
        .map((source) => source.relativePath)
    )
  return readable(before).symmetricDifference(readable(after)).size
}

/** Drops a file that is not the one a saved locator named, instead of standing in for it. */
function dropUnexpected(
  request: SourceSnapshotOpenRequest,
  files: readonly CapturedSource[],
  tally: CoverageTally
): { files: CapturedSource[]; changed: Set<string> } {
  const digests = new Map(files.map((file) => [file.relativePath, file.contentDigest]))
  const changed = new Set(
    selectedFiles(request)
      ?.filter(
        ({ relativePath, contentDigest }) =>
          contentDigest !== undefined && digests.get(relativePath) !== contentDigest
      )
      .map(({ relativePath }) => relativePath)
  )
  tally.omit('changed', [...changed].filter((path) => digests.has(path)).length)
  return { files: files.filter((file) => !changed.has(file.relativePath)), changed }
}

/** Pins a workspace's readable source. Only digests are kept; reads check them against the disk. */
export async function captureSource(
  workspace: { kind: 'git' | 'folder'; path: string },
  request: SourceSnapshotOpenRequest,
  context: CaptureContext,
  /** The tree behind `request.pin`, which the host resolved. */
  pinned?: Pick<PinnedSourceTree, 'tree' | 'repository'>
): Promise<SourceCapture> {
  const { signal, admit } = context
  const { kind } = workspace
  const { tree } = request
  if (kind === 'folder' && !pinned && (tree !== 'working' || request.base)) {
    throw new SourceUnavailable('no_revisions')
  }
  const root = await realpath(workspace.path)
  const identity = await sourceRootIdentity(root)
  const repository = pinned?.repository ?? ''
  const blobRoot = join(root, repository)
  const tally = new CoverageTally()
  let headCommit: string | null = null
  let baseCommit: string | null = null
  let files: CapturedSource[]
  try {
    if (pinned) {
      if ((await sourceDirectoryCheck(root)(repository)) !== 'directory') {
        throw new SourceUnavailable('pin_unavailable')
      }
      // HEAD stays out of the identity: it moves while a pinned tree never does.
      const [object] = await findGitObjects(blobRoot, [pinned.tree], signal)
      if (object?.type !== 'tree') {
        throw new SourceUnavailable('pin_unavailable')
      }
    } else if (kind === 'git') {
      headCommit = await sourceHeadCommit(root, signal)
      if (!headCommit && (tree !== 'working' || request.base)) {
        throw new SourceUnavailable('no_revisions')
      }
      if (request.base && headCommit) {
        baseCommit = await sourceBaseCommit(root, request.base, headCommit, signal)
        if (!baseCommit) {
          throw new SourceUnavailable('base_unavailable')
        }
      }
    }
    const revision =
      pinned?.tree ?? (tree === 'base' ? baseCommit : tree === 'head' ? headCommit : null)
    const listed = revision
      ? await listCommittedSources(root, revision, signal, repository)
      : await listWorkingSources(kind, root, signal)
    admit()
    const candidates = chooseCandidates(request, kind, listed, tally)
    if (revision) {
      files = await captureCommittedFiles(blobRoot, candidates, tally, context)
    } else {
      const selected = selectedFiles(request) !== null
      const working = await captureWorkingFiles(root, candidates, selected, tally, context)
      files = [...working, ...captureOverlays(request, kind, listed, tally)]
      const headMoved = kind === 'git' && (await sourceHeadCommit(root, signal)) !== headCommit
      const listedAgain = await listWorkingSources(kind, root, signal)
      tally.omit('changed', listingDifference(request, listed, listedAgain) + (headMoved ? 1 : 0))
    }
  } catch (error) {
    signal.throwIfAborted()
    throw (kind === 'git' || pinned) && !(error instanceof SourceUnavailable)
      ? new SourceUnavailable('git_unreadable')
      : error
  }
  files.sort((left, right) => (left.relativePath < right.relativePath ? -1 : 1))
  const kept = dropUnexpected(request, withinByteBudget(files, tally), tally)
  return {
    kind,
    root,
    rootIdentity: identity,
    blobRoot,
    tree,
    headCommit,
    baseCommit,
    manifestDigest: manifestDigest(kept.files),
    files: kept.files,
    changed: kept.changed,
    coverage: tally.summarize(kept.files, selectedFiles(request))
  }
}
