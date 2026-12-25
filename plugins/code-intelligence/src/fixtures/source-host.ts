import { createHash } from 'node:crypto'
import type {
  ApprovedRequirementsContext,
  Context,
  Invocation,
  OwnerApprovalsContext,
  SourceIdentity,
  SourceManifestEntry,
  SourceSnapshotOpenRequest,
  SourceSnapshotsContext
} from '@quirky/plugin-sdk'

type HostContext = Pick<
  Context,
  | 'approvedRequirements'
  | 'contracts'
  | 'invocation'
  | 'jobs'
  | 'ownerApprovals'
  | 'profile'
  | 'projects'
  | 'sourceSnapshots'
>
type Pinned = {
  operationId: string
  source: SourceIdentity
  entries: SourceManifestEntry[]
  files: ReadonlyMap<string, string>
  overlays: ReadonlyMap<string, string>
  /** Files that were asked for by digest and are gone. */
  gone: ReadonlySet<string>
}
export type SourceHostOptions = {
  kind?: SourceIdentity['kind']
  /** The files of the one commit that `base` can name. */
  base?: Record<string, string>
  /** The commit a Git workspace is at. */
  headCommit?: string
  /** The files of each tree the host pinned. */
  pins?: Record<string, Record<string, string>>
  projectKey?: string
  workspaceId?: string
  /** Who answers questions to the owner. Without it, nothing may ask. */
  ownerApprovals?: OwnerApprovalsContext
  /** What Heimdall answers. Without it, Heimdall isn't running on this host. */
  approvedRequirements?: ApprovedRequirementsContext
  contracts?: Record<string, number>
  /** Bytes of text in one read, where the real host uses 64 KiB. */
  pageBytes?: number
}

const OMITTED = {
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

/** Where HEAD left every base, since the host never reads the commit that was asked for. */
export const MERGE_BASE = 'e'.repeat(40)

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * Stands in for the host over files in memory. It follows the contract: a snapshot pins digests, a
 * read of a file that changed since is stale, and a withdrawn grant refuses every call.
 */
export function sourceHost(files: Record<string, string>, options: SourceHostOptions = {}) {
  const {
    kind: workspaceKind = 'git',
    projectKey = workspaceKind === 'git' ? 'project:p1' : 'folder:f1',
    workspaceId = workspaceKind === 'git' ? 'worktree:w1' : projectKey,
    pageBytes = 64 * 1024,
    ownerApprovals,
    approvedRequirements,
    contracts = {}
  } = options
  const pinned = new Map<string, Pinned>()
  const state = {
    disk: new Map(Object.entries(files)),
    headCommit: options.headCommit ?? 'a'.repeat(40),
    /** Null once the commit can't be reached any more. */
    base: options.base ? new Map(Object.entries(options.base)) : null,
    pins: new Map(
      Object.entries(options.pins ?? {}).map(([pin, tree]) => [pin, new Map(Object.entries(tree))])
    ),
    /** Files the host leaves out of a snapshot. It says how many, and never which. */
    omitted: new Set<string>(),
    granted: true,
    /** Taken out of the approved projects for now, which keeps what was approved. */
    detached: false,
    reads: [] as string[],
    opened: 0,
    requeued: [] as unknown[],
    /** Runs before each read answers, so a test can change something halfway. */
    beforeRead: null as ((relativePath: string) => void | Promise<void>) | null,
    pinned
  }

  function requireAccess(key: string, workspace = workspaceId): void {
    if (!state.granted || key !== projectKey || workspace !== workspaceId) {
      throw new Error('scope_denied')
    }
  }

  function chosen(
    { select, overlays }: SourceSnapshotOpenRequest,
    files: ReadonlyMap<string, string>
  ): string[] {
    const paths = new Set([
      ...files.keys(),
      ...(overlays ?? []).map(({ relativePath }) => relativePath)
    ])
    if (select?.kind === 'files') {
      const wanted = new Set(select.files.map(({ relativePath }) => relativePath))
      return [...paths].filter((path) => wanted.has(path))
    }
    const { within } = select ?? {}
    return within ? [...paths].filter((path) => path.startsWith(`${within}/`)) : [...paths]
  }

  const sourceSnapshots: SourceSnapshotsContext = {
    async open(request) {
      requireAccess(request.projectKey, request.workspaceId)
      const { tree = 'working' } = request
      const pinnedFiles = request.pin === undefined ? undefined : state.pins.get(request.pin)
      if (tree === 'pinned' && !pinnedFiles) {
        return { status: 'unavailable', reason: 'pin_unavailable' }
      }
      if (workspaceKind === 'folder' && tree !== 'working' && tree !== 'pinned') {
        return { status: 'unavailable', reason: 'no_revisions' }
      }
      if (tree === 'base' && options.base && !state.base) {
        return { status: 'unavailable', reason: 'base_unavailable' }
      }
      const files = pinnedFiles ?? ((tree === 'base' && state.base) || state.disk)
      const overlays = new Map(request.overlays?.map((one) => [one.relativePath, one]))
      const all = chosen(request, files)
      const captured = all.filter((path) => !state.omitted.has(path))
      const entries = captured.map((relativePath): SourceManifestEntry => {
        const overlay = overlays.get(relativePath)
        const text = overlay?.content ?? files.get(relativePath) ?? ''
        return {
          relativePath,
          contentDigest: digest(text),
          bytes: Buffer.byteLength(text),
          lines: text.split('\n').length,
          origin: overlay ? 'overlay' : 'working',
          ...(overlay ? { overlayVersion: overlay.version } : {})
        }
      })
      const identity = entries
        .map((one) => `${one.relativePath}\0${one.contentDigest}\0${one.overlayVersion ?? ''}`)
        .sort()
      const source: SourceIdentity = {
        hostId: 'local',
        projectKey,
        workspaceId,
        kind: workspaceKind,
        tree,
        headCommit: workspaceKind === 'git' && !pinnedFiles ? state.headCommit : null,
        baseCommit: request.base ? MERGE_BASE : null,
        manifestDigest: digest(identity.join('\n'))
      }
      const handle = `handle-${++state.opened}`
      const contents = new Map([...overlays].map(([path, { content }]) => [path, content]))
      const gone = new Set(
        request.select?.kind === 'files'
          ? request.select.files
              .filter((one) => one.contentDigest !== undefined && !all.includes(one.relativePath))
              .map((one) => one.relativePath)
          : []
      )
      pinned.set(handle, {
        operationId: request.operationId,
        source,
        entries,
        files,
        overlays: contents,
        gone
      })
      return {
        status: 'open',
        handle,
        expiresAt: Date.now() + 900_000,
        source,
        coverage: {
          state: captured.length === all.length && gone.size === 0 ? 'complete' : 'incomplete',
          files: entries.length,
          bytes: entries.reduce((total, { bytes }) => total + bytes, 0),
          omitted: {
            ...OMITTED,
            unreadable: all.length - captured.length,
            unavailable: gone.size
          }
        },
        openMs: 0
      }
    },
    async list({ projectKey: key, handle, cursor, limit = 500 }) {
      requireAccess(key)
      const snapshot = pinned.get(handle)
      if (!snapshot) {
        return { status: 'unavailable', reason: 'handle_unavailable' }
      }
      const from = Number(cursor ?? 0)
      const items = snapshot.entries.slice(from, from + limit)
      const next = from + items.length
      return {
        status: 'ok',
        items,
        cursor: next < snapshot.entries.length ? String(next) : null,
        source: snapshot.source,
        coverage: {
          state: 'complete',
          files: snapshot.entries.length,
          bytes: 0,
          omitted: { ...OMITTED }
        },
        expiresAt: Date.now() + 900_000
      }
    },
    async read({ projectKey: key, handle, relativePath, ...range }) {
      requireAccess(key)
      state.reads.push(relativePath)
      await state.beforeRead?.(relativePath)
      requireAccess(key)
      const snapshot = pinned.get(handle)
      if (!snapshot) {
        return { status: 'cancelled' }
      }
      if (snapshot.gone.has(relativePath)) {
        return { status: 'stale' }
      }
      const entry = snapshot.entries.find((one) => one.relativePath === relativePath)
      if (!entry) {
        return { status: 'unavailable', reason: 'not_in_snapshot' }
      }
      const text = snapshot.overlays.get(relativePath) ?? snapshot.files.get(relativePath)
      if (text === undefined || digest(text) !== entry.contentDigest) {
        return { status: 'stale' }
      }
      const { startLine, endLine } = 'cursor' in range ? {} : range
      const lines = text.split('\n').slice((startLine ?? 1) - 1, endLine)
      if (lines.length === 0) {
        return { status: 'unavailable', reason: 'range_unavailable' }
      }
      const bytes = Buffer.from(startLine === undefined ? text : lines.join('\n'))
      const from = 'cursor' in range ? Number(range.cursor) : 0
      let end = Math.min(bytes.length, from + pageBytes)
      // Never cut a character in half, as the real host promises.
      while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) {
        end -= 1
      }
      return {
        status: 'ok',
        text: bytes.toString('utf8', from, end),
        cursor: end < bytes.length ? String(end) : null,
        citation: {
          source: snapshot.source,
          coverage: 'complete',
          anchor: { relativePath, startLine: 1, endLine: 1, contentDigest: entry.contentDigest }
        },
        expiresAt: Date.now() + 900_000
      }
    },
    async close(target) {
      for (const [handle, { operationId }] of pinned) {
        if ('handle' in target ? target.handle === handle : target.operationId === operationId) {
          pinned.delete(handle)
          return { closed: true, usage: null }
        }
      }
      return { closed: false, usage: null }
    }
  }

  function context(
    directory: string,
    kind: Invocation['kind'] = 'local-cli',
    /** The host says so for a call that came through a live panel session. */
    panel = false
  ): HostContext {
    const unused = async () => {
      throw new Error('unused')
    }
    return {
      contracts,
      invocation: {
        kind,
        subject: 'test',
        projectKeys: [projectKey],
        ...(panel ? { panel: true as const } : {})
      },
      sourceSnapshots,
      approvedRequirements: {
        async list(input) {
          requireAccess(input.projectKey)
          return approvedRequirements?.list(input) ?? { state: 'unavailable' }
        },
        async read(input) {
          requireAccess(input.projectKey)
          return approvedRequirements?.read(input) ?? { state: 'unavailable' }
        },
        async verdicts(input) {
          requireAccess(input.projectKey)
          return approvedRequirements?.verdicts(input) ?? { state: 'unavailable' }
        }
      },
      ownerApprovals: ownerApprovals ?? { submit: unused, withdraw: unused, changes: unused },
      profile: { directory: async () => ({ path: directory, generation: 'test' }) },
      projects: {
        catalog: async () => ({
          approved: state.granted ? [projectKey] : ['project:other'],
          projects: [
            { id: projectKey.replace(/^project:/, ''), displayName: 'Test', sourceRepoIds: ['r1'] }
          ],
          repos: [{ id: 'r1', projectGroupId: null }],
          groups: [],
          folders: [],
          worktrees:
            workspaceKind === 'git'
              ? [{ id: workspaceId.replace(/^worktree:/, ''), repoId: 'r1', projectId: null }]
              : [],
          detached: state.detached ? [projectKey] : []
        })
      },
      jobs: {
        verify: unused,
        enqueue: unused,
        cancel: unused,
        wait: unused,
        signal: unused,
        async checkpoint(input) {
          state.requeued.push(input)
          return {
            jobId: input.lease.jobId,
            handler: 'index-sweep',
            version: 1,
            status: input.status,
            checkpoint: input.checkpoint,
            dueAt: input.dueAt ?? 0,
            attempts: 1
          }
        }
      }
    }
  }

  return { state, sourceSnapshots, context, projectKey, workspaceId }
}
