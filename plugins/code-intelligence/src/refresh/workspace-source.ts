import type {
  SourceManifestEntry,
  SourceSnapshotOpenRequest,
  SourceSnapshotOpenResult
} from '@quirky/plugin-sdk'
import { sha256 } from '../content-digest'
import type { IndexContext } from './index-context'
import type { IndexRequest } from './index-request'

type OpenSource = Extract<SourceSnapshotOpenResult, { status: 'open' }>

export type StopReason =
  | Extract<SourceSnapshotOpenResult, { status: 'unavailable' }>['reason']
  | 'source_changed'
  | 'snapshot_expired'

/** Ends a refresh without publishing. The reason names no file. */
export class RefreshStopped extends Error {
  constructor(readonly reason: StopReason) {
    super(reason)
    this.name = 'RefreshStopped'
  }
}

export class RefreshCancelled extends Error {
  constructor() {
    super('cancelled')
    this.name = 'RefreshCancelled'
  }
}

/** Long enough for a refresh that takes several commands. */
const SNAPSHOT_SECONDS = 900
const LIST_PAGE = 500
/** The host answers up to 16 reads of one snapshot at once and refuses more. */
export const READS_AT_ONCE = 8

/** Whether the host accepts this path. Settings and callers can name anything. */
export function isSourcePath(relativePath: string): boolean {
  return (
    relativePath.length <= 512 &&
    !/[\\\0]/.test(relativePath) &&
    relativePath
      .split('/')
      .every((segment) => !['', '.', '..', '.git'].includes(segment.toLowerCase()))
  )
}

/** One pinned snapshot. Every command that uses it passes its own access to the host. */
export class WorkspaceSource {
  private constructor(
    private readonly projectKey: string,
    readonly opened: OpenSource
  ) {}

  static async open(
    { sourceSnapshots }: IndexContext,
    { projectKey, workspaceId, tree, base, pin, within, overlays }: IndexRequest,
    operationId: string,
    select: SourceSnapshotOpenRequest['select'] = { kind: 'tree', ...(within ? { within } : {}) }
  ): Promise<WorkspaceSource> {
    const opened = await sourceSnapshots.open({
      operationId,
      projectKey,
      workspaceId,
      tree,
      ...(base ? { base } : {}),
      ...(pin ? { pin } : {}),
      select,
      ...(overlays.length > 0 && select.kind === 'tree' ? { overlays } : {}),
      ttlSeconds: SNAPSHOT_SECONDS
    })
    if (opened.status === 'cancelled') {
      throw new RefreshCancelled()
    }
    if (opened.status === 'unavailable') {
      throw new RefreshStopped(opened.reason)
    }
    return new WorkspaceSource(projectKey, opened)
  }

  async entries({ sourceSnapshots }: IndexContext): Promise<SourceManifestEntry[]> {
    const entries: SourceManifestEntry[] = []
    let cursor: string | undefined
    do {
      const page = await sourceSnapshots.list({ ...this.target(), cursor, limit: LIST_PAGE })
      if (page.status !== 'ok') {
        throw new RefreshStopped('snapshot_expired')
      }
      entries.push(...page.items)
      cursor = page.cursor ?? undefined
    } while (cursor !== undefined)
    // Equal manifests must give equal indexes, whatever order the host lists them in.
    return entries.sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1))
  }

  /** The whole text of one file, checked against the digest the manifest gave. */
  async text(
    { sourceSnapshots }: IndexContext,
    { relativePath, contentDigest }: SourceManifestEntry
  ): Promise<string> {
    const pages: string[] = []
    let cursor: string | null = null
    do {
      const page = await sourceSnapshots.read({
        ...this.target(),
        relativePath,
        ...(cursor === null ? {} : { cursor })
      })
      if (page.status === 'stale') {
        throw new RefreshStopped('source_changed')
      }
      if (page.status === 'cancelled') {
        throw new RefreshStopped('snapshot_expired')
      }
      if (page.status === 'unavailable') {
        throw new RefreshStopped(
          page.reason === 'handle_unavailable' ? 'snapshot_expired' : 'unreadable'
        )
      }
      pages.push(page.text)
      cursor = page.cursor
    } while (cursor !== null)
    const text = pages.join('')
    if (sha256(text) !== contentDigest) {
      throw new RefreshStopped('source_changed')
    }
    return text
  }

  /** The host checks the grant and the workspace again on every call, so this one asks nothing else. */
  async confirmAccess({ sourceSnapshots }: IndexContext): Promise<void> {
    const page = await sourceSnapshots.list({ ...this.target(), limit: 1 })
    if (page.status !== 'ok') {
      throw new RefreshStopped('snapshot_expired')
    }
  }

  async close({ sourceSnapshots }: IndexContext): Promise<void> {
    // The host ends the handle by itself later, so a failure here loses nothing.
    await sourceSnapshots.close(this.target()).catch(() => null)
  }

  private target() {
    return { projectKey: this.projectKey, handle: this.opened.handle }
  }
}
