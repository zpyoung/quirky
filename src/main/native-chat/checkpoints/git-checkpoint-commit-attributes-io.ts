import path from 'node:path'
import { gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import {
  isPathInAnyMutableWorktree,
  type WorktreeRootBounds
} from './git-checkpoint-attributes-guard'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'

const MAX_SYMLINK_TARGET_BYTES = 64 * 1024
const LIST_TREE_MAX_BUFFER = 16 * 1024 * 1024

export type CommitTreeEntry = {
  mode: string
  type: string
  oid: string
  rawSize: string
  path: string
}

function parseLsTreeRecord(record: string): CommitTreeEntry | null {
  const tab = record.indexOf('\t')
  if (tab === -1) {
    return null
  }
  const entryPath = record.slice(tab + 1)
  const [mode = '', type = '', oid = '', rawSize = ''] = record.slice(0, tab).trim().split(/\s+/)
  if (!entryPath || !/^[0-9a-f]{40,64}$/.test(oid)) {
    return null
  }
  return { mode, type, oid, rawSize, path: entryPath }
}

export async function lookupCommitTreeEntry(
  topTarget: CheckpointGitTarget,
  commitOid: string,
  relPath: string
): Promise<CommitTreeEntry | null> {
  const lsResult = await runCheckpointGit(
    topTarget,
    ['--literal-pathspecs', 'ls-tree', '-l', '-z', commitOid, '--', relPath],
    { allowNonZeroExit: true }
  )
  if (lsResult.exitCode !== 0) {
    throw new Error(
      lsResult.stderr.trim() || 'Could not inspect checkpoint core.attributesFile during restore.'
    )
  }
  for (const record of lsResult.stdout.split('\0')) {
    if (!record) {
      continue
    }
    const parsed = parseLsTreeRecord(record)
    if (parsed?.path === relPath) {
      return parsed
    }
  }
  return null
}

export async function lookupCommitTreeEntryCaseInsensitive(
  topTarget: CheckpointGitTarget,
  commitOid: string,
  parentSegments: readonly string[],
  targetSegment: string
): Promise<CommitTreeEntry | null> {
  const parentPrefix = parentSegments.length > 0 ? `${parentSegments.join('/')}/` : ''
  const args = [
    '--literal-pathspecs',
    'ls-tree',
    '-l',
    '-z',
    commitOid,
    ...(parentPrefix ? ['--', parentPrefix] : [])
  ]
  const lsResult = await runCheckpointGit(topTarget, args, {
    allowNonZeroExit: true,
    maxBuffer: LIST_TREE_MAX_BUFFER
  })
  if (lsResult.exitCode !== 0) {
    throw new Error(
      lsResult.stderr.trim() || 'Could not inspect checkpoint core.attributesFile during restore.'
    )
  }
  const loweredTarget = targetSegment.toLowerCase()
  let match: CommitTreeEntry | null = null
  for (const record of lsResult.stdout.split('\0')) {
    if (!record) {
      continue
    }
    const parsed = parseLsTreeRecord(record)
    if (!parsed || (parentPrefix && !parsed.path.startsWith(parentPrefix))) {
      continue
    }
    const baseName = parentPrefix ? parsed.path.slice(parentPrefix.length) : parsed.path
    if (baseName.includes('/') || baseName.toLowerCase() !== loweredTarget) {
      continue
    }
    if (match) {
      throw new Error(
        `Cannot restore checkpoint: ambiguous case-insensitive historical core.attributesFile path "${parsed.path}".`
      )
    }
    match = parsed
  }
  return match
}

export async function readCommitBlob(
  topTarget: CheckpointGitTarget,
  oid: string,
  maxBytes: number
): Promise<Buffer> {
  const blob = await gitExecFileAsyncBuffer(['cat-file', 'blob', oid], {
    cwd: topTarget.cwd,
    ...(topTarget.signal ? { signal: topTarget.signal } : {}),
    ...(topTarget.timeoutMs !== undefined ? { timeout: topTarget.timeoutMs } : {}),
    maxBuffer: maxBytes + 1024,
    admissionTier: 'interactive'
  })
  return blob.stdout
}

export async function readCommitSymlinkTarget(
  topTarget: CheckpointGitTarget,
  entry: CommitTreeEntry
): Promise<string> {
  const size = Number(entry.rawSize)
  if (!Number.isFinite(size) || size < 0 || size > MAX_SYMLINK_TARGET_BYTES) {
    throw new Error(
      `Cannot restore checkpoint: historical core.attributesFile symlink target exceeds ${MAX_SYMLINK_TARGET_BYTES} bytes.`
    )
  }
  const buf = await readCommitBlob(topTarget, entry.oid, MAX_SYMLINK_TARGET_BYTES)
  if (buf.length > MAX_SYMLINK_TARGET_BYTES) {
    throw new Error(
      `Cannot restore checkpoint: historical core.attributesFile symlink target exceeds ${MAX_SYMLINK_TARGET_BYTES} bytes.`
    )
  }
  if (buf.includes(0)) {
    throw new Error(
      'Cannot restore checkpoint: historical core.attributesFile symlink target contains a NUL byte.'
    )
  }
  const decoded = buf.toString('utf8')
  if (Buffer.compare(Buffer.from(decoded, 'utf8'), buf) !== 0) {
    throw new Error(
      'Cannot restore checkpoint: historical core.attributesFile symlink target is not valid UTF-8.'
    )
  }
  return decoded
}

export function isAbsoluteSymlinkTarget(rawTarget: string): boolean {
  return rawTarget.startsWith('/')
}

export function splitRelativeSymlinkTarget(rawTarget: string): string[] {
  const parts = rawTarget.split(/\/+/).filter((segment) => segment.length > 0)
  if (rawTarget.endsWith('/') && parts.length > 0) {
    parts.push('.')
  }
  return parts
}

function appendRawHostSegments(base: string, segments: readonly string[]): string {
  if (segments.length === 0) {
    return base
  }
  return `${base.endsWith(path.sep) ? base : `${base}${path.sep}`}${segments.join(path.sep)}`
}

export function buildEscapedHostPath(input: {
  ownRoot: WorktreeRootBounds
  absoluteTarget?: string
  relativeSegments?: readonly string[]
}): string {
  const trailing = input.relativeSegments ?? []
  if (input.absoluteTarget !== undefined) {
    return appendRawHostSegments(input.absoluteTarget, trailing)
  }
  const remaining = [...trailing]
  let base = input.ownRoot.realTopLevel
  while (remaining.length > 0 && (remaining[0] === '.' || remaining[0] === '..')) {
    if (remaining.shift() === '..') {
      base = path.dirname(base)
    }
  }
  return appendRawHostSegments(base, remaining)
}

export function assertNotInExtraWorktree(
  ownRoot: WorktreeRootBounds,
  allRoots: readonly WorktreeRootBounds[],
  checkedPaths: readonly string[]
): void {
  if (
    allRoots.length > 1 &&
    checkedPaths.some(
      (p) => isPathInAnyMutableWorktree(allRoots, p) && !isPathInAnyMutableWorktree([ownRoot], p)
    )
  ) {
    throw new Error(
      'Cannot restore checkpoint: historical core.attributesFile symlink resolves into another mutable worktree.'
    )
  }
}

export async function readRepoIgnoreCase(topTarget: CheckpointGitTarget): Promise<boolean> {
  const res = await runCheckpointGit(topTarget, ['config', '--bool', '--get', 'core.ignorecase'], {
    allowNonZeroExit: true
  })
  return res.exitCode === 0 && res.stdout.trim() === 'true'
}

export async function isIgnoredInWorktree(
  topTarget: CheckpointGitTarget,
  relPath: string
): Promise<boolean> {
  const safePath = relPath.startsWith(':') ? `./${relPath}` : relPath
  const result = await runCheckpointGit(
    topTarget,
    ['check-ignore', '--no-index', '-z', '--stdin'],
    {
      stdin: `${safePath}\0`,
      allowNonZeroExit: true
    }
  )
  if (result.exitCode > 1) {
    throw new Error(
      result.stderr.trim() ||
        `Could not check ignore status for historical core.attributesFile path "${relPath}".`
    )
  }
  return result.exitCode === 0 && result.stdout.split('\0').some((entry) => entry.length > 0)
}
