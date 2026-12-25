import { createHash } from 'node:crypto'
import type {
  Context,
  Invocation,
  SourceIdentity,
  SourceManifestEntry,
  SourceSnapshotOpenRequest,
  SourceSnapshotsContext
} from '@quirky/plugin-sdk'

type HostContext = Pick<Context, 'invocation' | 'jobs' | 'profile' | 'projects' | 'sourceSnapshots'>
type Pinned = {
  operationId: string
  source: SourceIdentity
  entries: SourceManifestEntry[]
  overlays: ReadonlyMap<string, string>
}
type Options = {
  projectKey?: string
  workspaceId?: string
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

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * Stands in for the host over files in memory. It follows the contract: a snapshot pins digests, a
 * read of a file that changed since is stale, and a withdrawn grant refuses every call.
 */
export function sourceHost(files: Record<string, string>, options: Options = {}) {
  const { projectKey = 'project:p1', workspaceId = 'worktree:w1', pageBytes = 64 * 1024 } = options
  const pinned = new Map<string, Pinned>()
  const state = {
    disk: new Map(Object.entries(files)),
    granted: true,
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

  function chosen({ select, overlays }: SourceSnapshotOpenRequest): string[] {
    const paths = new Set([
      ...state.disk.keys(),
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
      const overlays = new Map(request.overlays?.map((one) => [one.relativePath, one]))
      const entries = chosen(request).map((relativePath): SourceManifestEntry => {
        const overlay = overlays.get(relativePath)
        const text = overlay?.content ?? state.disk.get(relativePath) ?? ''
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
        kind: 'git',
        tree: request.tree ?? 'working',
        headCommit: 'a'.repeat(40),
        baseCommit: request.base ?? null,
        manifestDigest: digest(identity.join('\n'))
      }
      const handle = `handle-${++state.opened}`
      const contents = new Map([...overlays].map(([path, { content }]) => [path, content]))
      pinned.set(handle, {
        operationId: request.operationId,
        source,
        entries,
        overlays: contents
      })
      return {
        status: 'open',
        handle,
        expiresAt: Date.now() + 900_000,
        source,
        coverage: {
          state: 'complete',
          files: entries.length,
          bytes: entries.reduce((total, { bytes }) => total + bytes, 0),
          omitted: { ...OMITTED }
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
      const entry = snapshot.entries.find((one) => one.relativePath === relativePath)
      if (!entry) {
        return { status: 'unavailable', reason: 'not_in_snapshot' }
      }
      const text = snapshot.overlays.get(relativePath) ?? state.disk.get(relativePath)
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

  function context(directory: string, kind: Invocation['kind'] = 'local-cli'): HostContext {
    const unused = async () => {
      throw new Error('unused')
    }
    return {
      invocation: { kind, subject: 'test', projectKeys: [projectKey] },
      sourceSnapshots,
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
          worktrees: [{ id: workspaceId.replace(/^worktree:/, ''), repoId: 'r1', projectId: null }],
          detached: []
        })
      },
      jobs: {
        verify: unused,
        enqueue: unused,
        cancel: unused,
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
