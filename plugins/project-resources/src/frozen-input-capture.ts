import type { SourceCoverage, SourceSnapshotOpenRequest } from '@quirky/plugin-sdk'
import type { ResourceContext } from './approved-projects'
import { referenceTo } from './file-reference-state'
import {
  COPIED_KINDS,
  sha256,
  textProblem,
  type CapturedText,
  type FrozenSource
} from './frozen-input'
import { askForRecordText } from './record-provider'
import { ReferenceRefusal } from './reference-refusal'
import { normalizeRelativePath } from './relative-path'
import {
  OWNING_HOST,
  type ResourceEntry,
  type ResourceSource,
  type SavedLines
} from './resource-entry'
import { CopyNeedsCheckout } from './scoped-command'
import {
  CopySnapshots,
  requireOneFile,
  requireSmall,
  requireSmallFolder,
  type SnapshotFile
} from './snapshot-text'
import { checkoutsOf } from './source-check'
import { UNNAMED_SNIPPET } from './start-prompt'

type PathSource = Extract<ResourceSource, { kind: 'project-path' | 'workspace-path' }>
type RecordSource = Extract<ResourceSource, { kind: 'record' }>
type Select = SourceSnapshotOpenRequest['select']
type Place = { projectKey: string; workspaceId: string }
type CopyContext = Pick<ResourceContext, 'fileReferences' | 'requests' | 'sourceSnapshots'>

const MAX_PATH_LENGTH = 512
/** Leaves room for the digest in a revision, which other plugins keep to 256 characters. */
const PLAIN_REVISION = /^[!-~]{1,180}$/
const RECORD_TYPES = new Set(['issue', 'decision'])

const sourceOf = (
  { identity, name }: ResourceSource,
  kind: FrozenSource['kind'],
  more: Partial<FrozenSource> = {}
): FrozenSource => ({
  version: 1,
  kind,
  identity,
  name,
  hostId: OWNING_HOST,
  workspace: null,
  headCommit: null,
  uncommitted: null,
  manifestDigest: null,
  lines: null,
  record: null,
  coverage: null,
  keptText: null,
  ...more
})

/** Which checkout to read when none was chosen, or what is there when nobody ever looked. */
async function locate(
  { fileReferences }: CopyContext,
  source: PathSource,
  { projectKey, workspaceId }: { projectKey: string; workspaceId: string | undefined }
): Promise<{ workspaceId: string; item: 'file' | 'folder' }> {
  if (workspaceId !== undefined && source.item) {
    return { workspaceId, item: source.item }
  }
  const { lines: _checkedLater, ...anywhere } = source
  const reference = referenceTo(
    workspaceId === undefined
      ? anywhere
      : { ...anywhere, kind: 'workspace-path', workspaceKey: workspaceId }
  )
  if (!reference) {
    throw new ReferenceRefusal('unknown_workspace')
  }
  const [found] = (await fileReferences.inspect({ projectKey, references: [reference] })).results
  if (found?.reason === 'remote') {
    throw new ReferenceRefusal('copy_remote')
  }
  const [workspace, ...others] = found?.workspaces ?? []
  if (!found?.item || !workspace || !['available', 'ambiguous'].includes(found.state)) {
    throw new ReferenceRefusal('file_unavailable')
  }
  if (others.length > 0) {
    throw new CopyNeedsCheckout(checkoutsOf(found))
  }
  return { workspaceId: workspace.workspaceId, item: found.item }
}

function selectionOf(path: string, item: 'file' | 'folder'): Select {
  if (path === '.') {
    return { kind: 'tree' }
  }
  if (path.length > MAX_PATH_LENGTH || path.toLowerCase().split('/').includes('.git')) {
    throw new ReferenceRefusal('copy_reference_only')
  }
  return item === 'folder'
    ? { kind: 'tree', within: path }
    : { kind: 'files', files: [{ relativePath: path }] }
}

/** Cuts lines as the host does when it digests them, so the saved digest can be checked. */
function linesOf(text: string, { start, end, digest }: SavedLines): string {
  const lines = text.split('\n')
  if (lines.length > 1 && lines.at(-1) === '') {
    lines.pop()
  }
  const cut = lines.slice(start - 1, end).join('\n')
  if (sha256(cut) !== digest) {
    throw new ReferenceRefusal('lines_changed')
  }
  return cut
}

/** Each heading counts the lines below it, so a file can't pass for more than one. */
function folderText(files: SnapshotFile[]): string {
  const parts = files.map(({ relativePath, text }) => {
    const isEnded = text === '' || text.endsWith('\n')
    const lines = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
    const size = `${lines} ${lines === 1 ? 'line' : 'lines'}${isEnded ? '' : ', no final newline'}`
    return `=== ${JSON.stringify(relativePath)} (${size}) ===\n${text}${isEnded ? '' : '\n'}`
  })
  return parts.join('')
}

const omittedFrom = ({ omitted }: SourceCoverage): Record<string, number> =>
  Object.fromEntries(Object.entries(omitted).filter(([, count]) => count > 0))

/** Whether these files differ from the last commit. Null when nobody can tell. */
async function isUncommitted(
  snapshots: CopySnapshots,
  { workspaceId, select }: { workspaceId: string; select: Select },
  { headCommit, manifestDigest }: { headCommit: string | null; manifestDigest: string }
): Promise<boolean | null> {
  if (headCommit === null) {
    return null
  }
  const head = await snapshots.tryOpen({ workspaceId, tree: 'head', select })
  if (head.status !== 'open') {
    return null
  }
  if (head.source.headCommit !== headCommit) {
    throw new ReferenceRefusal('copy_changed')
  }
  const { unreadable, limit, changed } = head.coverage.omitted
  return unreadable + limit + changed > 0 ? null : head.source.manifestDigest !== manifestDigest
}

async function captureFiles(
  { sourceSnapshots }: CopyContext,
  source: PathSource,
  item: 'file' | 'folder',
  { projectKey, workspaceId }: Place
): Promise<CapturedText> {
  const { lines } = source
  const select = selectionOf(normalizeRelativePath(source.path), item)
  const snapshots = new CopySnapshots(sourceSnapshots, projectKey)
  try {
    const working = await snapshots.open({ workspaceId, tree: 'working', select })
    const { coverage } = working
    if (item === 'folder') {
      requireSmallFolder(coverage)
    } else {
      requireOneFile(coverage)
      if (!lines) {
        requireSmall(coverage)
      }
    }
    const { kind, headCommit, manifestDigest } = working.source
    const uncommitted = await isUncommitted(snapshots, { workspaceId, select }, working.source)
    // Read last: the host refuses a file that changed since the first snapshot.
    const files = await snapshots.files(working)
    const [file] = files
    if (!file) {
      throw new ReferenceRefusal('copy_failed')
    }
    return {
      source: sourceOf(source, source.kind, {
        hostId: working.source.hostId,
        workspace: workspaceId,
        headCommit,
        uncommitted,
        manifestDigest,
        lines: lines ? { start: lines.start, end: lines.end } : null,
        coverage: {
          files: coverage.files,
          bytes: coverage.bytes,
          omitted: item === 'folder' ? omittedFrom(coverage) : {}
        }
      }),
      revisionOf: kind === 'git' ? `git:${headCommit ?? 'unborn'}` : 'folder',
      text: item === 'folder' ? folderText(files) : lines ? linesOf(file.text, lines) : file.text
    }
  } finally {
    await snapshots.close()
  }
}

async function captureRecord(
  context: CopyContext,
  source: RecordSource,
  projectKey: string
): Promise<CapturedText> {
  const { pluginKey, recordType: type, recordId: id } = source
  if (pluginKey !== 'quirky.issues' || !RECORD_TYPES.has(type)) {
    throw new ReferenceRefusal('copy_reference_only')
  }
  const answer = await askForRecordText(context, projectKey, { pluginKey, type, id })
  if (answer.state === 'too_large') {
    throw new ReferenceRefusal('copy_too_large')
  }
  if (answer.state !== 'found') {
    throw new ReferenceRefusal(answer.state === 'missing' ? 'source_missing' : 'source_unavailable')
  }
  const { revision, text } = answer
  return {
    source: sourceOf(source, 'record', { record: { pluginKey, type, id, revision } }),
    revisionOf: `record:${PLAIN_REVISION.test(revision) ? revision : sha256(revision)}`,
    text
  }
}

/** Text the user typed is whole. Earlier releases never noted whether a picked one was cut. */
function keptTextOf({ source, provenance }: ResourceEntry): FrozenSource['keptText'] {
  const { capturedFrom, excerptShortened } = provenance
  if (source.kind === 'snippet' && capturedFrom !== 'terminal') {
    return 'whole'
  }
  return excerptShortened === undefined ? 'unknown' : excerptShortened ? 'start' : 'whole'
}

function captureKeptText(entry: ResourceEntry): CapturedText {
  const { id, source, excerpt, binding } = entry
  const text = source.kind === 'snippet' ? source.text : excerpt
  const kind = COPIED_KINDS.find((copied) => copied === source.kind)
  if (text === null || !kind) {
    throw new ReferenceRefusal('copy_reference_only')
  }
  // A snippet's name and identity are its text and a plain digest, which would outlive the copy.
  const named = source.kind === 'snippet' ? { identity: id, name: UNNAMED_SNIPPET } : {}
  return {
    source: sourceOf(source, kind, { ...named, keptText: keptTextOf(entry) }),
    revisionOf: `binding:${binding.revision}`,
    text
  }
}

function read(
  context: CopyContext,
  entry: ResourceEntry,
  request: { projectKey: string; workspaceId: string | undefined }
): Promise<CapturedText> | CapturedText {
  const { source } = entry
  switch (source.kind) {
    case 'project-path':
    case 'workspace-path':
      return locate(context, source, request).then(({ workspaceId, item }) =>
        captureFiles(context, source, item, { projectKey: request.projectKey, workspaceId })
      )
    case 'record':
      return captureRecord(context, source, request.projectKey)
    default:
      return captureKeptText(entry)
  }
}

/** The whole text of a resource as it is now, or a refusal. Never a part of it without saying so. */
export async function captureText(
  context: CopyContext,
  entry: ResourceEntry,
  request: { projectKey: string; workspaceId: string | undefined }
): Promise<CapturedText> {
  const captured = await read(context, entry, request)
  const problem = textProblem(captured.text)
  if (problem) {
    throw new ReferenceRefusal(problem)
  }
  return captured
}

/** The checkout to read. A resource of one checkout never comes from another. */
export function workspaceOf(
  source: ResourceSource,
  chosen: string | undefined
): string | undefined {
  if (source.kind !== 'workspace-path') {
    return source.kind === 'project-path' ? chosen : undefined
  }
  if (source.workspaceKey === undefined) {
    throw new ReferenceRefusal('unknown_workspace')
  }
  return source.workspaceKey
}
