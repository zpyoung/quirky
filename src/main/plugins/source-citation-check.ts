import { createHash } from 'node:crypto'
import type {
  CheckedCitation,
  CitedDiff,
  CitedLines,
  SourceRevision
} from '../../shared/plugins/source-citations'
import { SOURCE_SNAPSHOT_LIMITS } from '../../shared/plugins/source-snapshots'
import { locateInWorkspace, workspaceFileBytes } from './file-reference-location'
import type { ResolvedSnapshotWorkspace } from './plugin-source-snapshots'
import { findGitObjects, readGitBlobs } from './source-git-objects'
import { sourcePathExclusion } from './source-path-exclusion'
import { sourceLines } from './source-text-range'

type Workspace = NonNullable<ResolvedSnapshotWorkspace>
type Refused = { refusal: CheckedCitation }
type Read = { bytes: Buffer } | Refused
/** Where a citation opens. Without a diff, that is the file itself. */
export type CitedPlace = { diff: CitedDiff | null; linesDigest: string }

const REVISION_GONE = { refusal: { state: 'missing', reason: 'revision' } } as const
const NO_DIFF = { refusal: { state: 'unsupported', reason: 'diff' } } as const
const LINES_CHANGED = { refusal: { state: 'changed', reason: 'lines' } } as const

const digestOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** Finds the cited lines in the revision they were read from, and what can show them. */
export async function checkCitation(
  citation: CitedLines,
  workspace: Workspace,
  signal: AbortSignal,
  /** Set once the lines were sealed. The rest of the file may have changed since. */
  linesDigest?: string
): Promise<CitedPlace | Refused> {
  if (workspace.remote) {
    // A remote path is never looked up here, where another file can have the same one.
    return { refusal: { state: 'unsupported', reason: 'remote' } }
  }
  const { path, lines, revision, diff, contentDigest } = citation
  if (sourcePathExclusion(path) === 'secret') {
    // Any answer about its digest would let a plugin check its guesses at a short secret.
    return { refusal: { state: 'unsupported', reason: 'secret' } }
  }
  if (workspace.kind === 'folder' && (diff || revision.tree === 'commit')) {
    return NO_DIFF
  }
  const read = await readRevision(workspace.path, path, revision, signal)
  if ('refusal' in read) {
    return read
  }
  const found = sourceLines(read.bytes, lines)
  if (
    found?.end !== lines.end ||
    (linesDigest === undefined
      ? digestOf(read.bytes) !== contentDigest
      : found.digest !== linesDigest)
  ) {
    return LINES_CHANGED
  }
  const shown = await diffFor(workspace.path, citation, signal)
  return shown === null || 'kind' in shown ? { diff: shown, linesDigest: found.digest } : shown
}

async function readRevision(
  root: string,
  path: string,
  revision: SourceRevision,
  signal: AbortSignal
): Promise<Read> {
  if (revision.tree === 'working') {
    const located = await locateInWorkspace(root, path)
    if ('refusal' in located) {
      return { refusal: checked(located.refusal) }
    }
    if (located.found.item !== 'file' || located.found.path !== path) {
      return { refusal: { state: 'changed', reason: 'replaced' } }
    }
    const read = await workspaceFileBytes(root, path, signal)
    return 'refusal' in read ? { refusal: checked(read.refusal) } : read
  }
  const [object] = await findGitObjects(root, [`${revision.commit}:${path}`], signal)
  return object?.type === 'blob' ? readBlob(root, object, signal) : REVISION_GONE
}

async function readBlob(
  root: string,
  object: { oid: string; bytes: number },
  signal: AbortSignal
): Promise<Read> {
  if (object.bytes > SOURCE_SNAPSHOT_LIMITS.fileBytes) {
    return { refusal: { state: 'unsupported', reason: 'too_large' } }
  }
  const [blobs] = await Array.fromAsync(readGitBlobs(root, [object], signal))
  const bytes = blobs?.get(object.oid)
  return bytes ? { bytes } : REVISION_GONE
}

/** No answer names more than one checkout, so `ambiguous` never comes from a path in one of them. */
function checked({ state, reason }: { state: string; reason?: string }): CheckedCitation {
  if (state === 'missing') {
    return reason === 'workspace' ? { state, reason } : { state }
  }
  if (state === 'changed') {
    return { state, reason: reason === 'outside' ? 'outside' : 'replaced' }
  }
  if (state === 'unsupported') {
    return reason === 'too_large' ? { state, reason } : { state }
  }
  return { state: 'offline' }
}

async function diffFor(
  root: string,
  { path, revision, diff }: CitedLines,
  signal: AbortSignal
): Promise<CitedDiff | null | Refused> {
  if (!diff) {
    if (revision.tree === 'working') {
      return null
    }
    // The editor has no plain view of an old file, but a commit's diff holds the whole text.
    const { commit } = revision
    const [parent] = await findGitObjects(root, [`${commit}^1`], signal)
    return { kind: 'commit', commit, parent: parent?.oid ?? null }
  }
  const [original, modified] =
    diff.side === 'original' ? [revision, diff.other] : [diff.other, revision]
  if (original.tree !== 'commit') {
    return NO_DIFF
  }
  const base = original.commit
  const [known, before, staged, head] = await findGitObjects(
    root,
    [`${base}^{commit}`, `${base}:${path}`, `:0:${path}`, 'HEAD^{commit}'],
    signal
  )
  if (!known) {
    return REVISION_GONE
  }
  if (modified.tree === 'commit') {
    const [exists] = await findGitObjects(root, [`${modified.commit}^{commit}`], signal)
    return exists ? { kind: 'range', base, head: modified.commit } : REVISION_GONE
  }
  if (before?.oid === staged?.oid) {
    return { kind: 'unstaged' }
  }
  if (staged && head?.oid === base) {
    const [index, working] = await Promise.all([
      readBlob(root, staged, signal),
      workspaceFileBytes(root, path, signal)
    ])
    if ('bytes' in index && 'bytes' in working && index.bytes.equals(working.bytes)) {
      return { kind: 'staged' }
    }
  }
  // The index holds a third text, so either diff would show other lines than the cited ones.
  return NO_DIFF
}
