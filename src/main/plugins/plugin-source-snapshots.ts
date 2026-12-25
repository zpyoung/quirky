import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import {
  SOURCE_SNAPSHOT_LIMITS,
  sourceSnapshotCloseParams,
  sourceSnapshotCloseResult,
  sourceSnapshotListParams,
  sourceSnapshotListResult,
  sourceSnapshotOpenParams,
  sourceSnapshotOpenResult,
  sourceSnapshotReadParams,
  sourceSnapshotReadResult,
  type SourceIdentity,
  type SourceSnapshotCloseResult,
  type SourceSnapshotListResult,
  type SourceSnapshotOpenRequest,
  type SourceSnapshotOpenResult,
  type SourceSnapshotReadRequest,
  type SourceSnapshotReadResult
} from '../../shared/plugins/source-snapshots'
import { readContainedSource, sourceDirectoryCheck } from './contained-source-file'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  approvedCatalog,
  currentProjectGrants,
  requireApprovedWorkspace,
  type ProjectGrantsSource,
  type ProjectIdentities
} from './plugin-project-scopes'
import {
  captureSource,
  sourceRootIdentity,
  SourceUnavailable,
  type CapturedSource,
  type SourceCapture
} from './plugin-source-capture'
import { readGitBlobs } from './source-git-objects'
import { sourceTextRange } from './source-text-range'

const OPEN_DEADLINE_MS = 25_000

export type SourceSnapshotMethod =
  | 'sourceSnapshots.open'
  | 'sourceSnapshots.list'
  | 'sourceSnapshots.read'
  | 'sourceSnapshots.close'

// Declared here, not beside its resolver, so the CLI typecheck graph never reaches the store.
export type ResolvedSnapshotWorkspace = {
  kind: 'git' | 'folder'
  path: string
  remote: boolean
} | null

export type SourceSnapshotsPort = {
  resolveWorkspace: (workspaceId: string) => Promise<ResolvedSnapshotWorkspace>
}

type SourceSnapshotDeps = {
  sourceSnapshots?: SourceSnapshotsPort
  projectGrants?: ProjectGrantsSource
}

type OpenSnapshot = {
  capture: SourceCapture
  files: ReadonlyMap<string, CapturedSource>
  source: SourceIdentity
  expiresAt: number
  expiry: NodeJS.Timeout
}

/** One open operation, from the moment it starts capturing until it is closed or expires. */
type SnapshotRecord = {
  handle: string
  operationId: string
  pluginKey: string
  generation: string | undefined
  projectKey: string
  workspaceId: string
  abort: AbortController
  opened?: OpenSnapshot
  pendingReads: number
  usage: NonNullable<SourceSnapshotCloseResult['usage']>
}

type FileBytes = { kind: 'bytes'; bytes: Buffer } | { kind: 'stale' } | { kind: 'unreadable' }

const HANDLE_UNAVAILABLE = { status: 'unavailable', reason: 'handle_unavailable' } as const

function declaresSourceAccess({ manifest }: ValidDiscoveredPlugin): boolean {
  return (
    manifest.requires?.sourceSnapshots === 1 &&
    manifest.requires.projects === 1 &&
    manifest.requires.invocation === 1 &&
    manifest.capabilities.some((c) => c.kind === 'projects:read') &&
    manifest.capabilities.some((c) => c.kind === 'sourceSnapshots:read')
  )
}

/** Owns every open source snapshot on this host and checks who may read it, on every call. */
export class PluginSourceSnapshots {
  private readonly records = new Map<string, SnapshotRecord>()

  constructor(
    private readonly catalog: (() => Promise<ProjectIdentities>) | undefined,
    private readonly deps: SourceSnapshotDeps = {}
  ) {}

  async dispatch(
    plugin: ValidDiscoveredPlugin,
    method: SourceSnapshotMethod,
    input: unknown,
    check: () => void
  ) {
    switch (method) {
      case 'sourceSnapshots.open':
        return sourceSnapshotOpenResult.parse(
          await this.open(plugin, sourceSnapshotOpenParams.parse(input), check)
        )
      case 'sourceSnapshots.list': {
        const query = sourceSnapshotListParams.parse(input)
        return sourceSnapshotListResult.parse(await this.list(plugin, query, check))
      }
      case 'sourceSnapshots.read':
        return sourceSnapshotReadResult.parse(
          await this.read(plugin, sourceSnapshotReadParams.parse(input), check)
        )
      case 'sourceSnapshots.close': {
        const target = sourceSnapshotCloseParams.parse(input)
        return sourceSnapshotCloseResult.parse(this.close(plugin, target))
      }
    }
  }

  revokePlugin(pluginKey: string): void {
    for (const record of this.records.values()) {
      if (record.pluginKey === pluginKey) {
        this.release(record)
      }
    }
  }

  private release(record: SnapshotRecord): void {
    this.records.delete(record.handle)
    clearTimeout(record.opened?.expiry)
    record.opened = undefined
    record.abort.abort()
  }

  private owned(plugin: ValidDiscoveredPlugin): SnapshotRecord[] {
    return [...this.records.values()].filter(
      (record) => record.pluginKey === plugin.pluginKey && record.generation === plugin.generation
    )
  }

  private find(plugin: ValidDiscoveredPlugin, projectKey: string, handle: string) {
    return this.owned(plugin).find(
      (record) => record.handle === handle && record.projectKey === projectKey && record.opened
    )
  }

  /** The owner can withdraw a project while a plugin still runs, so the stored grant counts too. */
  private requireGrant(plugin: ValidDiscoveredPlugin, projectKey: string): string[] {
    const { projectGrants } = this.deps
    const granted = projectGrants
      ? (currentProjectGrants(projectGrants)[plugin.pluginKey] ?? [])
      : (plugin.projectScopes ?? [])
    if (
      !declaresSourceAccess(plugin) ||
      !plugin.projectScopes?.includes(projectKey) ||
      !granted.includes(projectKey)
    ) {
      for (const record of this.owned(plugin).filter((open) => open.projectKey === projectKey)) {
        this.release(record)
      }
      throw new Error('scope_denied')
    }
    return [...plugin.projectScopes]
  }

  private async authorize(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    workspaceId: string,
    check: () => void
  ): Promise<void> {
    check()
    const scopes = this.requireGrant(plugin, projectKey)
    if (!this.catalog) {
      throw new Error('unsupported_contract')
    }
    const identities = await this.catalog().catch(() => {
      throw new Error('catalog_unavailable')
    })
    check()
    this.requireGrant(plugin, projectKey)
    requireApprovedWorkspace(approvedCatalog(identities, scopes), projectKey, workspaceId)
  }

  private async open(
    plugin: ValidDiscoveredPlugin,
    request: SourceSnapshotOpenRequest,
    check: () => void
  ): Promise<SourceSnapshotOpenResult> {
    const { sourceSnapshots: port } = this.deps
    const { operationId, projectKey, workspaceId } = request
    if (!port) {
      throw new Error('unsupported_contract')
    }
    await this.authorize(plugin, projectKey, workspaceId, check)
    if (request.hostId !== undefined && request.hostId !== LOCAL_EXECUTION_HOST_ID) {
      return { status: 'unavailable', reason: 'wrong_host' }
    }
    const owned = this.owned(plugin)
    if (owned.some((record) => record.operationId === operationId)) {
      return { status: 'unavailable', reason: 'operation_in_use' }
    }
    if (owned.length >= SOURCE_SNAPSHOT_LIMITS.handlesPerPlugin) {
      return { status: 'unavailable', reason: 'too_many_handles' }
    }
    const record: SnapshotRecord = {
      handle: randomUUID(),
      operationId,
      pluginKey: plugin.pluginKey,
      generation: plugin.generation,
      projectKey,
      workspaceId,
      abort: new AbortController(),
      pendingReads: 0,
      usage: { openMs: 0, reads: 0, bytesRead: 0, staleReads: 0, cancelledReads: 0 }
    }
    this.records.set(record.handle, record)
    try {
      const result = await this.capture(plugin, request, record, port, check)
      if (result.status !== 'open') {
        this.release(record)
      }
      return result
    } catch (error) {
      this.release(record)
      throw error
    }
  }

  private async capture(
    plugin: ValidDiscoveredPlugin,
    request: SourceSnapshotOpenRequest,
    record: SnapshotRecord,
    port: SourceSnapshotsPort,
    check: () => void
  ): Promise<SourceSnapshotOpenResult> {
    const startedAt = performance.now()
    const deadline = AbortSignal.timeout(OPEN_DEADLINE_MS)
    const signal = AbortSignal.any([record.abort.signal, deadline])
    const { projectKey, workspaceId } = request
    const admit = () => {
      try {
        check()
        this.requireGrant(plugin, projectKey)
      } catch (error) {
        record.abort.abort()
        throw error
      }
    }
    let capture: SourceCapture
    try {
      const workspace = await port.resolveWorkspace(workspaceId)
      if (!workspace) {
        return { status: 'unavailable', reason: 'not_found' }
      }
      if (workspace.remote) {
        return { status: 'unavailable', reason: 'peer_unsupported' }
      }
      signal.throwIfAborted()
      capture = await captureSource(workspace, request, { signal, admit })
    } catch (error) {
      admit()
      if (record.abort.signal.aborted) {
        return { status: 'cancelled' }
      }
      if (deadline.aborted) {
        return { status: 'unavailable', reason: 'timed_out' }
      }
      // Filesystem and Git errors quote absolute paths, so none of their text goes back.
      return {
        status: 'unavailable',
        reason: error instanceof SourceUnavailable ? error.reason : 'unreadable'
      }
    }
    await this.authorize(plugin, projectKey, workspaceId, check)
    if (record.abort.signal.aborted) {
      return { status: 'cancelled' }
    }
    if (!(await this.standsAtRoot(record, capture, port))) {
      return record.abort.signal.aborted
        ? { status: 'cancelled' }
        : { status: 'unavailable', reason: 'not_found' }
    }
    const openMs = Math.round(performance.now() - startedAt)
    const ttlMs = request.ttlSeconds * 1000
    const expiresAt = Date.now() + ttlMs
    const expiry = setTimeout(() => this.release(record), ttlMs)
    expiry.unref()
    const { kind, tree, headCommit, baseCommit, manifestDigest, coverage } = capture
    const source: SourceIdentity = {
      hostId: LOCAL_EXECUTION_HOST_ID,
      projectKey,
      workspaceId,
      kind,
      tree,
      headCommit,
      baseCommit,
      manifestDigest
    }
    record.usage.openMs = openMs
    record.opened = {
      capture,
      files: new Map(capture.files.map((file) => [file.relativePath, file])),
      source,
      expiresAt,
      expiry
    }
    return { status: 'open', handle: record.handle, expiresAt, source, coverage, openMs }
  }

  /** Whether the workspace still lives in the same folder the snapshot was taken from. */
  private async standsAtRoot(
    record: SnapshotRecord,
    capture: SourceCapture,
    port: SourceSnapshotsPort
  ): Promise<boolean> {
    try {
      const workspace = await port.resolveWorkspace(record.workspaceId)
      return (
        !!workspace &&
        !workspace.remote &&
        workspace.kind === capture.kind &&
        (await realpath(workspace.path)) === capture.root &&
        (await sourceRootIdentity(capture.root)) === capture.rootIdentity &&
        !record.abort.signal.aborted
      )
    } catch {
      return false
    }
  }

  /** The live snapshot behind a handle, after proving again that this plugin may read it. */
  private async current(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    handle: string,
    check: () => void
  ): Promise<{ record: SnapshotRecord; opened: OpenSnapshot } | null> {
    check()
    this.requireGrant(plugin, projectKey)
    const record = this.find(plugin, projectKey, handle)
    if (!record?.opened || !this.deps.sourceSnapshots) {
      return null
    }
    try {
      await this.authorize(plugin, projectKey, record.workspaceId, check)
    } catch (error) {
      if (error instanceof Error && error.message === 'scope_denied') {
        this.release(record)
      }
      throw error
    }
    if (!record.opened) {
      return null
    }
    const { opened } = record
    if (Date.now() >= opened.expiresAt) {
      this.release(record)
      return null
    }
    return { record, opened }
  }

  private async list(
    plugin: ValidDiscoveredPlugin,
    query: { projectKey: string; handle: string; cursor?: string; limit: number },
    check: () => void
  ): Promise<SourceSnapshotListResult> {
    const live = await this.current(plugin, query.projectKey, query.handle, check)
    if (!live) {
      return HANDLE_UNAVAILABLE
    }
    const { capture, source, expiresAt } = live.opened
    const start = Number(query.cursor ?? 0)
    const end = start + query.limit
    return {
      status: 'ok',
      items: capture.files
        .slice(start, end)
        .map(({ relativePath, contentDigest, bytes, lines, overlayVersion, content }) => ({
          relativePath,
          contentDigest,
          bytes,
          lines,
          ...(overlayVersion === undefined
            ? { origin: content.kind === 'blob' ? 'committed' : 'working' }
            : { origin: 'overlay', overlayVersion })
        })),
      cursor: end < capture.files.length ? String(end) : null,
      source,
      coverage: capture.coverage,
      expiresAt
    }
  }

  private async read(
    plugin: ValidDiscoveredPlugin,
    request: SourceSnapshotReadRequest,
    check: () => void
  ): Promise<SourceSnapshotReadResult> {
    const { projectKey, handle, relativePath } = request
    const live = await this.current(plugin, projectKey, handle, check)
    const { sourceSnapshots: port } = this.deps
    if (!live || !port) {
      return HANDLE_UNAVAILABLE
    }
    const { record, opened } = live
    const { usage } = record
    if (opened.capture.changed.has(relativePath)) {
      usage.staleReads += 1
      return { status: 'stale' }
    }
    const file = opened.files.get(relativePath)
    if (!file) {
      return { status: 'unavailable', reason: 'not_in_snapshot' }
    }
    if (record.pendingReads >= SOURCE_SNAPSHOT_LIMITS.readsPerHandle) {
      return { status: 'unavailable', reason: 'busy' }
    }
    record.pendingReads += 1
    let content: FileBytes
    try {
      content = (await this.standsAtRoot(record, opened.capture, port))
        ? await fileBytes(opened.capture.root, file, record.abort.signal)
        : { kind: 'stale' }
    } catch {
      content = { kind: 'unreadable' }
    } finally {
      record.pendingReads -= 1
    }
    check()
    this.requireGrant(plugin, projectKey)
    // Closing or expiry during the read wins over whatever the read found.
    if (record.abort.signal.aborted || Date.now() >= opened.expiresAt) {
      usage.cancelledReads += 1
      return { status: 'cancelled' }
    }
    if (content.kind === 'stale') {
      usage.staleReads += 1
      return { status: 'stale' }
    }
    if (content.kind === 'unreadable') {
      return { status: 'unavailable', reason: 'unreadable' }
    }
    const range = sourceTextRange(content.bytes, file.contentDigest, request)
    if (!range) {
      return { status: 'unavailable', reason: 'range_unavailable' }
    }
    usage.reads += 1
    usage.bytesRead += range.bytes
    return {
      status: 'ok',
      text: range.text,
      cursor: range.cursor,
      citation: {
        source: opened.source,
        coverage: opened.capture.coverage.state,
        anchor: {
          relativePath,
          startLine: range.startLine,
          endLine: range.endLine,
          contentDigest: file.contentDigest
        }
      },
      expiresAt: opened.expiresAt
    }
  }

  /** Needs no grant: giving access back must still work after the owner withdrew it. */
  private close(
    plugin: ValidDiscoveredPlugin,
    target: { projectKey: string; handle?: string; operationId?: string }
  ): SourceSnapshotCloseResult {
    const record = this.owned(plugin).find(
      (candidate) =>
        candidate.projectKey === target.projectKey &&
        (target.handle === undefined
          ? candidate.operationId === target.operationId
          : candidate.handle === target.handle && !!candidate.opened)
    )
    if (!record) {
      return { closed: false, usage: null }
    }
    const usage = record.opened ? { ...record.usage } : null
    if (usage) {
      usage.cancelledReads += record.pendingReads
    }
    this.release(record)
    return { closed: true, usage }
  }
}

/** The exact bytes the snapshot recorded, or a refusal; never whatever the path holds now. */
async function fileBytes(
  root: string,
  { relativePath, contentDigest, content }: CapturedSource,
  signal: AbortSignal
): Promise<FileBytes> {
  if (content.kind === 'memory') {
    return { kind: 'bytes', bytes: content.bytes }
  }
  let bytes: Buffer | undefined
  if (content.kind === 'blob') {
    const [blobs] = await Array.fromAsync(readGitBlobs(root, [{ ...content, bytes: 0 }], signal))
    bytes = blobs?.get(content.oid)
    if (!bytes) {
      return { kind: 'unreadable' }
    }
  } else {
    const read = await readContainedSource(root, relativePath, sourceDirectoryCheck(root), signal)
    if (read.kind !== 'file') {
      return { kind: read.kind === 'unreadable' ? 'unreadable' : 'stale' }
    }
    bytes = read.bytes
  }
  return createHash('sha256').update(bytes).digest('hex') === contentDigest
    ? { kind: 'bytes', bytes }
    : { kind: 'stale' }
}
