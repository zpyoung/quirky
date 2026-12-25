import type {
  SourceCoverage,
  SourceManifestEntry,
  SourceSnapshotOpenRequest,
  SourceSnapshotOpenResult,
  SourceSnapshotReadResult
} from '@quirky/plugin-sdk'
import { randomUUID } from 'node:crypto'
import type { ResourceContext } from './approved-projects'
import { MAX_COPY_BYTES, sha256 } from './frozen-input'
import { ReferenceRefusal } from './reference-refusal'

type Opened = Extract<SourceSnapshotOpenResult, { status: 'open' }>
type Failed<T extends { status: string }> = Exclude<T, { status: 'open' | 'ok' }>
export type SnapshotRequest = Pick<
  SourceSnapshotOpenRequest,
  'projectKey' | 'workspaceId' | 'tree' | 'select'
>
export type SnapshotFile = SourceManifestEntry & { text: string }

const LIST_PAGE = 500
/** The host refuses more than 16 at once. */
const READS_AT_ONCE = 8
/** More would be too large with their headings alone. */
const MAX_FILES = 1100

function openRefusal(result: Failed<SourceSnapshotOpenResult>): ReferenceRefusal {
  switch (result.status === 'unavailable' ? result.reason : null) {
    case 'peer_unsupported':
      return new ReferenceRefusal('copy_remote')
    case 'not_found':
    case 'unreadable':
    case 'git_unreadable':
      return new ReferenceRefusal('file_unavailable')
    default:
      return new ReferenceRefusal('copy_failed')
  }
}

function readRefusal(result: Failed<SourceSnapshotReadResult>): ReferenceRefusal {
  if (result.status === 'stale') {
    return new ReferenceRefusal('copy_changed')
  }
  return new ReferenceRefusal(
    result.status === 'unavailable' && result.reason === 'unreadable'
      ? 'file_unavailable'
      : 'copy_failed'
  )
}

function requireComplete({ state, omitted }: SourceCoverage): void {
  if (state === 'complete') {
    return
  }
  if (omitted.changed > 0) {
    throw new ReferenceRefusal('copy_changed')
  }
  throw new ReferenceRefusal(omitted.limit > 0 ? 'copy_too_large' : 'file_unavailable')
}

/** Why the one file that was asked for has no text. The host calls that incomplete too. */
export function requireOneFile(coverage: SourceCoverage): void {
  const { omitted } = coverage
  if (omitted.secret > 0) {
    throw new ReferenceRefusal('copy_protected')
  }
  if (omitted.oversized > 0) {
    throw new ReferenceRefusal('copy_too_large')
  }
  if (omitted.binary + omitted.generated + omitted.link + omitted.unsupported > 0) {
    throw new ReferenceRefusal('copy_unreadable')
  }
  requireComplete(coverage)
}

/** Refused before anything is read when no copy of it could be small enough. */
export function requireSmallFolder(coverage: SourceCoverage): void {
  requireComplete(coverage)
  if (coverage.files === 0) {
    throw new ReferenceRefusal('copy_unreadable')
  }
  if (coverage.files > MAX_FILES) {
    throw new ReferenceRefusal('copy_too_large')
  }
  requireSmall(coverage)
}

export function requireSmall({ bytes }: SourceCoverage): void {
  if (bytes > MAX_COPY_BYTES) {
    throw new ReferenceRefusal('copy_too_large')
  }
}

/** The snapshots of one copy. The host ends any that isn't closed after a few minutes. */
export class CopySnapshots {
  private readonly snapshots: ResourceContext['sourceSnapshots']
  private readonly projectKey: string
  private readonly handles: string[] = []

  constructor(snapshots: ResourceContext['sourceSnapshots'], projectKey: string) {
    this.snapshots = snapshots
    this.projectKey = projectKey
  }

  async open(request: Omit<SnapshotRequest, 'projectKey'>): Promise<Opened> {
    const result = await this.tryOpen(request)
    if (result.status !== 'open') {
      throw openRefusal(result)
    }
    return result
  }

  async tryOpen(request: Omit<SnapshotRequest, 'projectKey'>): Promise<SourceSnapshotOpenResult> {
    const { projectKey } = this
    const operationId = `inputs-${randomUUID()}`
    const result = await this.snapshots.open({ operationId, projectKey, ...request })
    if (result.status === 'open') {
      this.handles.push(result.handle)
    }
    return result
  }

  /** Every file in path order, checked against the digest that the snapshot gave it. */
  async files({ handle }: Opened): Promise<SnapshotFile[]> {
    const entries = await this.entries(handle)
    const files: SnapshotFile[] = []
    for (let at = 0; at < entries.length; at += READS_AT_ONCE) {
      const batch = entries.slice(at, at + READS_AT_ONCE)
      files.push(
        ...(await Promise.all(
          batch.map(async (entry) => ({ ...entry, text: await this.text(handle, entry) }))
        ))
      )
    }
    return files
  }

  async close(): Promise<void> {
    const { projectKey } = this
    await Promise.all(
      this.handles.map((handle) => this.snapshots.close({ projectKey, handle }).catch(() => null))
    )
  }

  private async entries(handle: string): Promise<SourceManifestEntry[]> {
    const { projectKey } = this
    const entries: SourceManifestEntry[] = []
    let cursor: string | null = null
    do {
      const page: Awaited<ReturnType<ResourceContext['sourceSnapshots']['list']>> =
        await this.snapshots.list({
          projectKey,
          handle,
          limit: LIST_PAGE,
          ...(cursor === null ? {} : { cursor })
        })
      if (page.status !== 'ok') {
        throw new ReferenceRefusal('copy_failed')
      }
      entries.push(...page.items)
      cursor = page.cursor
    } while (cursor !== null)
    return entries.toSorted((a, b) => (a.relativePath < b.relativePath ? -1 : 1))
  }

  private async text(
    handle: string,
    { relativePath, contentDigest }: SourceManifestEntry
  ): Promise<string> {
    const { projectKey } = this
    const pages: string[] = []
    let cursor: string | null = null
    do {
      const page: SourceSnapshotReadResult = await this.snapshots.read({
        projectKey,
        handle,
        relativePath,
        ...(cursor === null ? {} : { cursor })
      })
      if (page.status !== 'ok') {
        throw readRefusal(page)
      }
      pages.push(page.text)
      cursor = page.cursor
    } while (cursor !== null)
    const text = pages.join('')
    if (sha256(text) !== contentDigest) {
      throw new ReferenceRefusal('copy_changed')
    }
    return text
  }
}
