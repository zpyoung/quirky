import { z } from 'zod'
import { projectScope } from './project-catalog'

export const commitHash = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
export const snapshotKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)

export const snapshotWorkspaceId = z
  .string()
  .regex(/^(worktree|folder):[^\0\r\n]+$/)
  .max(4110)

export const snapshotRelativePath = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => {
    if (value.startsWith('/') || value.startsWith('\\') || value.includes('\0')) {
      return false
    }
    const segments = value.split(/[\\/]/)
    return (
      segments.length > 0 &&
      segments.every(
        (segment) => segment.length > 0 && segment !== '.' && segment !== '..' && segment !== '.git'
      )
    )
  }, 'must be a portable relative path inside the workspace')

const FORBIDDEN_ENV_KEYS: Record<string, true> = {
  PATH: true,
  HOME: true,
  SHELL: true,
  LD_PRELOAD: true,
  LD_LIBRARY_PATH: true,
  NODE_OPTIONS: true,
  GIT_EXEC_PATH: true,
  GIT_SSH_COMMAND: true,
  GIT_DIR: true,
  GIT_WORK_TREE: true,
  GIT_INDEX_FILE: true
}

const snapshotEnvKey = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]{0,63}$/)
  .refine(
    (key) => !Object.hasOwn(FORBIDDEN_ENV_KEYS, key) && !key.startsWith('DYLD_'),
    'restricted environment variable'
  )

export const snapshotOverlaySchema = z.strictObject({
  relativePath: snapshotRelativePath,
  content: z.string().max(512 * 1024)
})

export const executionSnapshotReadScope = z.strictObject({
  scopeId: snapshotKey,
  leaseId: snapshotKey,
  token: snapshotKey,
  runId: snapshotKey
})

export const executionSnapshotStateParams = z.strictObject({
  projectKey: projectScope,
  workspaceId: snapshotWorkspaceId,
  hostId: z.string().min(1).max(256).optional(),
  scope: executionSnapshotReadScope.optional()
})

export const executionSnapshotStateResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('git'),
    headOid: commitHash.nullable(),
    dirty: z.boolean(),
    dirtyPaths: z.array(z.string().max(1024)).max(500),
    branch: z.string().max(512).nullable(),
    activeSessions: z.number().int().nonnegative()
  }),
  z.strictObject({
    state: z.literal('folder'),
    activeSessions: z.number().int().nonnegative()
  }),
  z.strictObject({
    state: z.literal('unavailable'),
    reason: z.enum([
      'not_found',
      'peer_offline',
      'peer_unsupported',
      'git_unreadable',
      'scope_denied'
    ])
  })
])

export const executionSnapshotRunParams = z.strictObject({
  operationId: snapshotKey,
  projectKey: projectScope,
  workspaceId: snapshotWorkspaceId,
  hostId: z.string().min(1).max(256).optional(),
  scope: executionSnapshotReadScope.optional(),
  baseRef: commitHash.optional(),
  overlays: z.array(snapshotOverlaySchema).max(16).optional(),
  command: z.string().min(1).max(4096),
  cwdRelative: snapshotRelativePath.optional(),
  env: z
    .record(snapshotEnvKey, z.string().max(1024))
    .refine((value) => Object.keys(value).length <= 16, 'too many environment variables')
    .optional(),
  timeoutSeconds: z.number().int().min(1).max(600).default(120)
})

export const executionSnapshotRunResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('completed'),
    exitCode: z.number().int().nullable(),
    timedOut: z.boolean(),
    stdout: z.string().max(32768),
    stderr: z.string().max(32768),
    headBefore: commitHash.nullable(),
    headAfter: commitHash.nullable(),
    sourceChanged: z.boolean(),
    durationMs: z.number().int().nonnegative()
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum([
      'folder_workspace',
      'not_found',
      'peer_offline',
      'peer_unsupported',
      'git_unreadable',
      'snapshot_failed',
      'scope_denied',
      'cancelled'
    ])
  })
])

export type ExecutionSnapshotStateQuery = z.infer<typeof executionSnapshotStateParams>
export type ExecutionSnapshotStateResult = z.infer<typeof executionSnapshotStateResult>
export type ExecutionSnapshotRunRequest = z.infer<typeof executionSnapshotRunParams>
export type ExecutionSnapshotRunResult = z.infer<typeof executionSnapshotRunResult>
