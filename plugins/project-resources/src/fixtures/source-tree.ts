import type { SourceCoverage, SourceSnapshotOpenRequest } from '@quirky/plugin-sdk'
import { randomUUID } from 'node:crypto'
import type { ResourceContext } from '../approved-projects'
import { sha256 } from '../frozen-input'

type Snapshots = ResourceContext['sourceSnapshots']
type Capture = Extract<Awaited<ReturnType<Snapshots['open']>>, { status: 'open' }> & {
  files: Map<string, string>
}

/** Small, so every file takes more than one answer. */
const LIST_PAGE = 2
const READ_CHARACTERS = 8
const NOTHING: SourceCoverage['omitted'] = {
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

/** A checkout that the source snapshots of a test read. It answers as the host does. */
export class SourceTree {
  head: string | null = 'a'.repeat(40)
  /** What the last commit holds, by path. */
  committed = new Map<string, string>()
  /** What is on disk, by path. A read refuses a file that changed since its snapshot. */
  files = new Map<string, string>()
  /** What the working tree leaves out. */
  omitted: Partial<SourceCoverage['omitted']> = {}
  readonly open = new Map<string, Capture>()

  commit(files: Record<string, string>): this {
    this.committed = new Map(Object.entries(files))
    this.files = new Map(this.committed)
    return this
  }

  readonly snapshots: Snapshots = {
    open: async ({ projectKey, workspaceId, tree = 'working', select }) => {
      const isHead = tree === 'head'
      if (isHead && this.head === null) {
        return { status: 'unavailable', reason: 'no_revisions' }
      }
      const files = this.selected(isHead ? this.committed : this.files, select)
      const isMissing = select?.kind === 'files' && files.size < select.files.length
      const omitted = { ...NOTHING, ...(isHead ? {} : this.omitted) }
      const { changed, unreadable, unavailable, limit } = omitted
      const handle = randomUUID()
      const capture: Capture = {
        status: 'open',
        handle,
        expiresAt: Date.now() + 300_000,
        openMs: 1,
        source: {
          hostId: 'local',
          projectKey,
          workspaceId,
          kind: 'git',
          tree,
          headCommit: this.head,
          baseCommit: null,
          manifestDigest: sha256(JSON.stringify([...files]))
        },
        coverage: {
          state:
            isMissing || changed + unreadable + unavailable + limit > 0 ? 'incomplete' : 'complete',
          files: files.size,
          bytes: [...files.values()].reduce((sum, text) => sum + Buffer.byteLength(text), 0),
          omitted
        },
        files
      }
      this.open.set(handle, capture)
      const { files: _kept, ...answer } = capture
      return answer
    },
    list: async ({ handle, cursor }) => {
      const capture = this.open.get(handle)
      if (!capture) {
        return { status: 'unavailable', reason: 'handle_unavailable' }
      }
      const { files, source, coverage, expiresAt } = capture
      const end = Number(cursor ?? 0) + LIST_PAGE
      return {
        status: 'ok',
        items: [...files].slice(end - LIST_PAGE, end).map(([relativePath, text]) => ({
          relativePath,
          contentDigest: sha256(text),
          bytes: Buffer.byteLength(text),
          lines: text.split('\n').length,
          origin: 'working'
        })),
        cursor: end < files.size ? String(end) : null,
        source,
        coverage,
        expiresAt
      }
    },
    read: async ({ handle, relativePath, ...range }) => {
      const capture = this.open.get(handle)
      const text = capture?.files.get(relativePath)
      if (!capture || text === undefined) {
        return { status: 'unavailable', reason: 'handle_unavailable' }
      }
      if (this.files.get(relativePath) !== text) {
        return { status: 'stale' }
      }
      const start = 'cursor' in range ? Number(range.cursor) : 0
      const end = start + READ_CHARACTERS
      return {
        status: 'ok',
        text: text.slice(start, end),
        cursor: end < text.length ? String(end) : null,
        citation: {
          source: capture.source,
          coverage: capture.coverage.state,
          anchor: { relativePath, startLine: 1, endLine: 1, contentDigest: sha256(text) }
        },
        expiresAt: capture.expiresAt
      }
    },
    close: async (target) => ({
      closed: 'handle' in target && this.open.delete(target.handle),
      usage: null
    })
  }

  private selected(
    files: Map<string, string>,
    select: SourceSnapshotOpenRequest['select'] = { kind: 'tree' }
  ): Map<string, string> {
    const isSelected = (path: string) =>
      select.kind === 'files'
        ? select.files.some(({ relativePath }) => relativePath === path)
        : select.within === undefined || path.startsWith(`${select.within}/`)
    return new Map([...files].filter(([path]) => isSelected(path)))
  }
}
