import { randomUUID } from 'node:crypto'
import { requestOf } from '../flow/pinned-index'
import type { IndexContext } from '../refresh/index-context'
import { RefreshCancelled, RefreshStopped, WorkspaceSource } from '../refresh/workspace-source'
import type { GenerationRecord } from '../store/index-generation'
import type { BehaviorChange, Gap, SideCitation, SideName } from './behavior-contract'

/** With a page of changes, this stays below the 64 KiB a scoped request may return. */
const MAX_BYTES = 12 * 1024
const MAX_QUOTE = 240
/** Files one side may open. Each is read whole, to check its digest. */
const MAX_FILES = 20

type Unread = { path: string; reason: string }

/** The cited lines, cut to size. Columns count from the first line. */
function quoteOf(
  text: string,
  [line, column, lastLine, lastColumn]: SideCitation['range']
): string {
  const lines = text.split(/\r\n|[\n\r\u2028\u2029]/).slice(line - 1, lastLine)
  const last = lines.length - 1
  const cited = lines
    .map((one, at) => one.slice(at === 0 ? column : 0, at === last ? lastColumn : undefined))
    .join('\n')
  return cited.length > MAX_QUOTE ? `${cited.slice(0, MAX_QUOTE)}…` : cited
}

/** Reads files of one source, each only when it still has the digest the index was made from. */
async function textsOf(
  context: IndexContext,
  projectKey: string,
  record: GenerationRecord,
  digests: ReadonlyMap<string, string>
): Promise<{ texts: Map<string, string>; unread: Unread[] }> {
  const texts = new Map<string, string>()
  const unread: Unread[] = []
  const wanted = [...digests].slice(0, MAX_FILES)
  let source: WorkspaceSource | null = null
  try {
    source = await WorkspaceSource.open(context, requestOf(projectKey, record), randomUUID(), {
      kind: 'files',
      files: wanted.map(([relativePath, contentDigest]) => ({ relativePath, contentDigest }))
    })
    const { baseCommit, headCommit, tree } = source.opened.source
    const same =
      (tree !== 'base' || baseCommit === record.source.baseCommit) &&
      (tree !== 'head' || headCommit === record.source.headCommit)
    const entries = same ? await source.entries(context) : []
    for (const [path, contentDigest] of wanted) {
      const entry = entries.find((one) => one.relativePath === path)
      if (entry?.contentDigest === contentDigest) {
        texts.set(path, await source.text(context, entry))
      } else {
        unread.push({ path, reason: 'source_changed' })
      }
    }
  } catch (error) {
    if (!(error instanceof RefreshStopped) && !(error instanceof RefreshCancelled)) {
      throw error
    }
    const reason = error instanceof RefreshStopped ? error.reason : 'cancelled'
    const missing = wanted.filter(
      ([path]) => !texts.has(path) && !unread.some((one) => one.path === path)
    )
    unread.push(...missing.map(([path]) => ({ path, reason })))
  } finally {
    await source?.close(context)
  }
  return { texts, unread }
}

/** Adds the cited lines to a page of changes, and says for each file it can't read why not. */
export async function withQuotes(
  context: IndexContext,
  projectKey: string,
  records: Record<SideName, GenerationRecord>,
  changes: readonly BehaviorChange[]
): Promise<{ changes: BehaviorChange[]; gaps: Gap[] }> {
  const gaps: Gap[] = []
  const texts: Record<SideName, ReadonlyMap<string, string>> = {
    before: new Map(),
    after: new Map()
  }
  for (const side of ['before', 'after'] as const) {
    const cited = changes.flatMap((change) => change[side]?.citations ?? [])
    const digests = new Map(cited.map(({ path, contentDigest }) => [path, contentDigest]))
    if (digests.size === 0) {
      continue
    }
    const read = await textsOf(context, projectKey, records[side], digests)
    texts[side] = read.texts
    const left = digests.size - MAX_FILES
    gaps.push(
      ...read.unread.map(({ path, reason }) => ({
        side,
        reason: 'source_unavailable' as const,
        path,
        detail: reason
      })),
      ...(left > 0 ? [{ side, reason: 'source_unavailable' as const, count: left }] : [])
    )
  }
  let used = 0
  let unquoted = 0
  const quoted = (citations: readonly SideCitation[]) =>
    citations.map((one) => {
      const text = texts[one.side].get(one.path)
      if (text === undefined) {
        return one
      }
      const quote = quoteOf(text, one.range)
      const bytes = Buffer.byteLength(JSON.stringify(quote))
      if (used + bytes > MAX_BYTES) {
        unquoted += 1
        return one
      }
      used += bytes
      return { ...one, quote }
    })
  const answered = changes.map((change) => ({
    ...change,
    before: change.before && { ...change.before, citations: quoted(change.before.citations) },
    after: change.after && { ...change.after, citations: quoted(change.after.citations) }
  }))
  return {
    changes: answered,
    gaps:
      unquoted > 0
        ? [...gaps, { reason: 'source_unavailable', count: unquoted, detail: 'quote_limit' }]
        : gaps
  }
}
