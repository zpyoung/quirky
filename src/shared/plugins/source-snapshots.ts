import { z } from 'zod'
import {
  commitHash,
  snapshotKey,
  snapshotRelativePath,
  snapshotWorkspaceId
} from './execution-snapshots'
import { projectScope } from './project-catalog'

export const SOURCE_SNAPSHOT_LIMITS = {
  files: 20_000,
  totalBytes: 256 * 1024 * 1024,
  fileBytes: 1024 * 1024,
  selectedFiles: 500,
  overlays: 16,
  handlesPerPlugin: 8,
  readsPerHandle: 16,
  listPage: 500,
  rangeBytes: 64 * 1024,
  defaultTtlSeconds: 300,
  maxTtlSeconds: 900
} as const

// macOS volumes ignore case, so `.GIT/config` names the same file as `.git/config`.
export const namesRepositoryMetadata = (path: string): boolean =>
  path.split(/[\\/]/).some((segment) => segment.toLowerCase() === '.git')

export const sourceRelativePath = snapshotRelativePath.refine(
  (value) => !namesRepositoryMetadata(value),
  'must not name repository metadata'
)
const contentDigest = z.string().regex(/^[a-f0-9]{64}$/)
const sourceHandle = z.uuid()
const count = z.number().int().nonnegative()
const line = z.number().int().min(1).max(100_000_000)
const member = { projectKey: projectScope, handle: sourceHandle }
const uniquePaths = (rows: readonly { relativePath: string }[]) =>
  new Set(rows.map((row) => row.relativePath)).size === rows.length

const selection = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('tree'), within: sourceRelativePath.optional() }),
  z.strictObject({
    kind: z.literal('files'),
    files: z
      .array(
        z.strictObject({
          relativePath: sourceRelativePath,
          contentDigest: contentDigest.optional()
        })
      )
      .min(1)
      .max(SOURCE_SNAPSHOT_LIMITS.selectedFiles)
      .refine(uniquePaths, 'duplicate path')
  })
])

export const sourceSnapshotOpenParams = z
  .strictObject({
    operationId: snapshotKey,
    projectKey: projectScope,
    workspaceId: snapshotWorkspaceId,
    hostId: z.string().min(1).max(256).optional(),
    tree: z.enum(['working', 'head', 'base', 'pinned']).default('working'),
    base: commitHash.optional(),
    /** A tree this host pinned for this project and workspace. No plugin can make one. */
    pin: contentDigest.optional(),
    select: selection.default({ kind: 'tree' }),
    overlays: z
      .array(
        z.strictObject({
          relativePath: sourceRelativePath,
          version: snapshotKey,
          content: z.string().max(SOURCE_SNAPSHOT_LIMITS.fileBytes)
        })
      )
      .max(SOURCE_SNAPSHOT_LIMITS.overlays)
      .refine(uniquePaths, 'duplicate path')
      .optional(),
    ttlSeconds: z
      .number()
      .int()
      .min(30)
      .max(SOURCE_SNAPSHOT_LIMITS.maxTtlSeconds)
      .default(SOURCE_SNAPSHOT_LIMITS.defaultTtlSeconds)
  })
  .refine((value) => value.tree !== 'base' || value.base !== undefined, 'base tree needs a base')
  .refine((value) => value.tree === 'working' || !value.overlays, 'overlays need the working tree')
  .refine(
    (value) => (value.tree === 'pinned') === (value.pin !== undefined),
    'a pinned tree needs its pin, and no other tree has one'
  )
  .refine((value) => value.tree !== 'pinned' || !value.base, 'a pinned tree has no base')

/** Names no path: a plugin learns how much was left out and why, never what. */
const omitted = z.strictObject({
  secret: count,
  generated: count,
  binary: count,
  oversized: count,
  link: count,
  unsupported: count,
  unavailable: count,
  changed: count,
  unreadable: count,
  limit: count
})
export type SourceOmission = keyof z.infer<typeof omitted>

const coverage = z.strictObject({
  state: z.enum(['complete', 'incomplete']),
  files: count,
  bytes: count,
  omitted
})

const sourceIdentity = z.strictObject({
  hostId: z.string().min(1).max(256),
  projectKey: projectScope,
  workspaceId: snapshotWorkspaceId,
  kind: z.enum(['git', 'folder']),
  tree: z.enum(['working', 'head', 'base', 'pinned']),
  headCommit: commitHash.nullable(),
  baseCommit: commitHash.nullable(),
  manifestDigest: contentDigest
})

export const sourceSnapshotOpenResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('open'),
    handle: sourceHandle,
    expiresAt: count,
    source: sourceIdentity,
    coverage,
    openMs: count
  }),
  z.strictObject({ status: z.literal('cancelled') }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum([
      'not_found',
      'wrong_host',
      'peer_unsupported',
      'git_unreadable',
      'no_revisions',
      'base_unavailable',
      'pin_unavailable',
      'too_many_handles',
      'operation_in_use',
      'timed_out',
      'unreadable'
    ])
  })
])

export const sourceSnapshotListParams = z.strictObject({
  ...member,
  cursor: z
    .string()
    .regex(/^\d{1,6}$/)
    .optional(),
  limit: z.number().int().min(1).max(SOURCE_SNAPSHOT_LIMITS.listPage).default(200)
})

export const sourceSnapshotListResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ok'),
    items: z
      .array(
        z.strictObject({
          relativePath: sourceRelativePath,
          contentDigest,
          bytes: count,
          lines: count,
          origin: z.enum(['committed', 'working', 'overlay']),
          overlayVersion: snapshotKey.optional()
        })
      )
      .max(SOURCE_SNAPSHOT_LIMITS.listPage),
    cursor: z.string().nullable(),
    source: sourceIdentity,
    coverage,
    expiresAt: count
  }),
  // One reason for a closed, expired, foreign or invented handle, so none of them can be probed.
  z.strictObject({ status: z.literal('unavailable'), reason: z.literal('handle_unavailable') })
])

export const sourceSnapshotReadParams = z
  .strictObject({
    ...member,
    relativePath: sourceRelativePath,
    startLine: line.optional(),
    endLine: line.optional(),
    cursor: z
      .string()
      .regex(/^\d{1,7}\.\d{1,7}\.[a-f0-9]{16}$/)
      .optional()
  })
  .refine(
    (value) => !value.cursor || (value.startLine === undefined && value.endLine === undefined),
    'a cursor already carries its range'
  )
  .refine((value) => (value.startLine ?? 1) <= (value.endLine ?? Infinity), 'empty line range')

/** Safe to keep: it identifies a passage and can check one later, but it never opens a file. */
const sourceCitation = z.strictObject({
  source: sourceIdentity,
  coverage: z.enum(['complete', 'incomplete']),
  anchor: z.strictObject({
    relativePath: sourceRelativePath,
    startLine: line,
    endLine: line,
    contentDigest
  })
})

export const sourceSnapshotReadResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ok'),
    text: z.string().max(SOURCE_SNAPSHOT_LIMITS.rangeBytes),
    cursor: z.string().nullable(),
    citation: sourceCitation,
    expiresAt: count
  }),
  z.strictObject({ status: z.literal('stale') }),
  z.strictObject({ status: z.literal('cancelled') }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum([
      'handle_unavailable',
      'not_in_snapshot',
      'range_unavailable',
      'busy',
      'unreadable'
    ])
  })
])

export const sourceSnapshotCloseParams = z
  .strictObject({
    projectKey: projectScope,
    handle: sourceHandle.optional(),
    operationId: snapshotKey.optional()
  })
  .refine(
    (value) => (value.handle === undefined) !== (value.operationId === undefined),
    'name a handle or an operation'
  )

export const sourceSnapshotCloseResult = z.strictObject({
  closed: z.boolean(),
  usage: z
    .strictObject({
      openMs: count,
      reads: count,
      bytesRead: count,
      staleReads: count,
      cancelledReads: count
    })
    .nullable()
})

export type SourceSnapshotOpenRequest = z.infer<typeof sourceSnapshotOpenParams>
export type SourceSnapshotOpenResult = z.infer<typeof sourceSnapshotOpenResult>
export type SourceSnapshotListResult = z.infer<typeof sourceSnapshotListResult>
export type SourceSnapshotReadRequest = z.infer<typeof sourceSnapshotReadParams>
export type SourceSnapshotReadResult = z.infer<typeof sourceSnapshotReadResult>
export type SourceSnapshotCloseResult = z.infer<typeof sourceSnapshotCloseResult>
export type SourceIdentity = z.infer<typeof sourceIdentity>
export type SourceCoverage = z.infer<typeof coverage>
