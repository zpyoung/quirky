import { randomUUID } from 'node:crypto'
import type { CitedLines, SourceRevision } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { digestSchema } from '../content-digest'
import { sourceOf } from '../refresh/index-request'
import { relativePath } from '../refresh/index-view'
import type { GenerationRecord } from '../store/index-generation'
import {
  explorerCommand,
  projectKey,
  unavailable,
  withGeneration,
  type ExplorerContext
} from './explorer-scope'

/** Lines around a citation. More than this belongs in the editor. */
const CONTEXT_LINES = 3
const MAX_LINES = 40
const MAX_LINE_LENGTH = 400

const line = z.int().min(1).max(100_000_000)

type SourceState = 'available' | 'changed' | 'missing' | 'offline' | 'unsupported'
type Place = { path: string; contentDigest: string; startLine: number; endLine: number }
type Excerpt = { firstLine: number; lines: string[] }

/** Where an index was read. Null when a commit it was read from is not known. */
function revisionOf({ source }: GenerationRecord): SourceRevision | null {
  if (source.tree === 'working') {
    return { tree: 'working' }
  }
  if (source.tree === 'pinned') {
    return null
  }
  const commit = source.tree === 'base' ? source.baseCommit : source.headCommit
  return commit === null ? null : { tree: 'commit', commit }
}

/** The change a reviewer would look at: what the workspace has on top of its last commit, or of a base. */
function diffOf({ source }: GenerationRecord): CitedLines['diff'] {
  const { kind, tree, headCommit, baseCommit } = source
  if (kind !== 'git' || headCommit === null || tree === 'head' || tree === 'pinned') {
    return undefined
  }
  const head: SourceRevision = { tree: 'commit', commit: headCommit }
  return tree === 'working'
    ? { side: 'modified', other: head }
    : baseCommit === headCommit
      ? undefined
      : { side: 'original', other: head }
}

async function excerptOf(
  { sourceSnapshots }: ExplorerContext,
  record: GenerationRecord,
  { path, contentDigest, startLine, endLine }: Place
): Promise<{ state: SourceState; excerpt?: Excerpt }> {
  const { projectKey: project, workspaceId, tree, base, pin } = sourceOf(record)
  const operationId = randomUUID()
  const opened = await sourceSnapshots.open({
    operationId,
    projectKey: project,
    workspaceId,
    tree,
    ...(base === undefined ? {} : { base }),
    ...(pin === undefined ? {} : { pin }),
    select: { kind: 'files', files: [{ relativePath: path, contentDigest }] },
    ttlSeconds: 60
  })
  if (opened.status !== 'open') {
    const gone = opened.status === 'unavailable' && opened.reason === 'not_found'
    return { state: gone ? 'missing' : 'offline' }
  }
  const { handle } = opened
  try {
    const firstLine = Math.max(1, startLine - CONTEXT_LINES)
    const read = await sourceSnapshots.read({
      projectKey: project,
      handle,
      relativePath: path,
      startLine: firstLine,
      endLine: Math.min(endLine + CONTEXT_LINES, firstLine + MAX_LINES - 1)
    })
    if (read.status !== 'ok') {
      // A read answers `stale` for a file that changed and for one that is gone.
      if (read.status === 'stale' && opened.coverage.omitted.unavailable > 0) {
        return { state: 'missing' }
      }
      const reason = read.status === 'unavailable' ? read.reason : read.status
      const changed = reason === 'stale' || reason === 'range_unavailable'
      return { state: changed ? 'changed' : reason === 'not_in_snapshot' ? 'missing' : 'offline' }
    }
    if (read.citation.anchor.contentDigest !== contentDigest) {
      return { state: 'changed' }
    }
    const lines = read.text.split('\n').slice(0, MAX_LINES)
    return {
      state: 'available',
      excerpt: { firstLine, lines: lines.map((one) => one.slice(0, MAX_LINE_LENGTH)) }
    }
  } finally {
    await sourceSnapshots.close({ projectKey: project, handle })
  }
}

/**
 * Shows cited lines as they were indexed, or says why it can't. A window on this computer also gets
 * references that open them. A paired device has no editor here, so it gets the same lines to read and
 * nothing to open.
 */
export const readSource = explorerCommand(
  z.strictObject({
    projectKey,
    generationId: digestSchema,
    path: relativePath,
    contentDigest: z.string().max(128),
    startLine: line,
    endLine: line
  }),
  withGeneration(async ({ context, caller, input, index }, { partition, record }) => {
    const { path, contentDigest, startLine } = input
    // Only files of this index can be read, and only as this index knows them.
    if (index.store.module(partition, path)?.contentDigest !== contentDigest) {
      return unavailable('generation_unavailable')
    }
    const place = { path, contentDigest, startLine, endLine: Math.max(startLine, input.endLine) }
    const { state, excerpt } = await excerptOf(context, record, place)
    if (caller.kind !== 'desktop') {
      const reason = state === 'available' ? 'paired' : null
      return { status: 'ok', state, reason, ...(excerpt ? { excerpt } : {}) }
    }
    const revision = revisionOf(record)
    if (state !== 'available' || !revision) {
      return { status: 'ok', state, reason: null, ...(excerpt ? { excerpt } : {}) }
    }
    const lines: CitedLines = {
      workspaceId: record.source.workspaceId,
      path,
      contentDigest,
      lines: { start: startLine, end: place.endLine },
      revision
    }
    const diff = diffOf(record)
    const { results } = await context.fileReferences.cite({
      projectKey: input.projectKey,
      citations: [lines, ...(diff ? [{ ...lines, diff }] : [])]
    })
    const [file, change] = results
    return {
      status: 'ok',
      state: file?.state ?? 'offline',
      reason: file?.reason ?? null,
      // Lines that changed between the two reads are not what was cited.
      excerpt: file?.state === 'changed' || file?.state === 'missing' ? null : excerpt,
      open: file?.reference ?? null,
      diff: change?.reference ?? null,
      diffSide: diff?.side ?? null
    }
  })
)

/** Opens lines through the host, which checks the grant, the workspace and the text again. */
export const openSource = explorerCommand(
  z.strictObject({ projectKey, reference: z.string().min(1).max(8192) }),
  async ({ context, input }) => {
    const { opened, result } = await context.fileReferences.openCited(input)
    return { status: 'ok', opened, state: result.state, reason: result.reason ?? null }
  }
)
