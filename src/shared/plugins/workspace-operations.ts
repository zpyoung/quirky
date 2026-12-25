import { z } from 'zod'
import { projectScope } from './project-catalog'

export const workspaceOperationId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
export const workspaceHandle = z.string().min(1).max(256)
const branchName = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => !value.startsWith('-') && !value.includes('..') && !/[\0\r\n~^:?*[\]\\]/.test(value),
    'invalid branch name'
  )

export const safeRelativeFilePath = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.startsWith('\\') &&
      !value.includes('\0') &&
      !value
        .split(/[\\/]/)
        .some((segment) => segment === '' || segment === '.' || segment === '..'),
    'must be a safe relative path'
  )

const seedFile = z.strictObject({
  relativePath: safeRelativeFilePath,
  content: z.string().max(1_048_576)
})

export const workspaceCreateWorktreeParams = z.strictObject({
  operationId: workspaceOperationId,
  projectKey: projectScope,
  repoId: workspaceHandle,
  branch: branchName,
  baseRef: z.string().min(1).max(256).optional(),
  hostId: workspaceHandle.optional()
})

export const workspaceCreateWorktreeResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('created'),
    workspaceId: workspaceHandle,
    hostId: workspaceHandle,
    branch: branchName,
    path: z.string().min(1).max(4096)
  }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum([
      'branch_exists',
      'repo_not_found',
      'peer_offline',
      'scope_denied',
      'creation_failed'
    ]),
    reason: z.string().min(1).max(1000)
  })
])

export const workspaceRemoveWorktreeParams = z.strictObject({
  operationId: workspaceOperationId,
  projectKey: projectScope,
  workspaceId: workspaceHandle,
  hostId: workspaceHandle.optional(),
  expectedHeadOid: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional()
})

export const workspaceRemoveWorktreeResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('removed') }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum([
      'not_found',
      'dirty',
      'head_mismatch',
      'active_sessions',
      'peer_offline',
      'scope_denied',
      'removal_failed'
    ]),
    reason: z.string().min(1).max(1000)
  })
])

export const workspaceCreateFolderParams = z.strictObject({
  operationId: workspaceOperationId,
  projectKey: projectScope,
  name: z
    .string()
    .min(1)
    .max(128)
    .refine((value) => !/[\\/\0]/.test(value) && value !== '.' && value !== '..'),
  seedFiles: z.array(seedFile).max(32).optional()
})

export const workspaceCreateFolderResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('created'),
    workspaceId: workspaceHandle,
    hostId: workspaceHandle,
    path: z.string().min(1).max(4096),
    createdFiles: z.array(safeRelativeFilePath)
  }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum(['already_exists', 'scope_denied', 'creation_failed']),
    reason: z.string().min(1).max(1000)
  })
])

export const workspaceDeleteFolderParams = z.strictObject({
  operationId: workspaceOperationId,
  projectKey: projectScope,
  workspaceId: workspaceHandle
})

export const workspaceDeleteFolderResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('deleted') }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum(['not_found', 'not_owned', 'active_sessions', 'scope_denied', 'removal_failed']),
    reason: z.string().min(1).max(1000)
  })
])

export const workspaceInspectParams = z.strictObject({
  projectKey: projectScope,
  workspaceId: workspaceHandle,
  hostId: workspaceHandle.optional()
})

export const workspaceInspectResult = z.strictObject({
  exists: z.boolean(),
  kind: z.enum(['git', 'folder', 'missing']),
  reachable: z.boolean(),
  branch: z.string().nullable(),
  headOid: z.string().nullable(),
  dirty: z.boolean().nullable(),
  dirtyPaths: z.array(z.string()).max(200),
  unpushedCommits: z.number().int().nonnegative().nullable(),
  merged: z.boolean().nullable(),
  activeSessions: z.number().int().nonnegative()
})

export const workspaceReadFileParams = z.strictObject({
  projectKey: projectScope,
  workspaceId: workspaceHandle,
  relativePath: safeRelativeFilePath
})

export const workspaceReadFileResult = z.discriminatedUnion('found', [
  z.strictObject({
    found: z.literal(true),
    content: z.string(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/)
  }),
  z.strictObject({ found: z.literal(false) })
])

export const workspaceWriteFileParams = z.strictObject({
  operationId: workspaceOperationId,
  projectKey: projectScope,
  workspaceId: workspaceHandle,
  relativePath: safeRelativeFilePath,
  content: z.string().max(1_048_576),
  expectedSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable()
    .optional()
})

export const workspaceWriteFileResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('written'),
    sha256: z.string().regex(/^[a-f0-9]{64}$/)
  }),
  z.strictObject({
    status: z.literal('conflict'),
    currentSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable()
  })
])

export const workspaceCopyFileParams = z.strictObject({
  operationId: workspaceOperationId,
  projectKey: projectScope,
  fromWorkspaceId: workspaceHandle,
  fromRelativePath: safeRelativeFilePath,
  toWorkspaceId: workspaceHandle,
  toRelativePath: safeRelativeFilePath
})

export const workspaceCopyFileResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('copied'),
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/)
  }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum(['not_found', 'too_large', 'scope_denied', 'copy_failed']),
    reason: z.string().min(1).max(1000)
  })
])

export type WorkspaceCreateWorktreeParams = z.infer<typeof workspaceCreateWorktreeParams>
export type WorkspaceCreateWorktreeResult = z.infer<typeof workspaceCreateWorktreeResult>
export type WorkspaceRemoveWorktreeParams = z.infer<typeof workspaceRemoveWorktreeParams>
export type WorkspaceRemoveWorktreeResult = z.infer<typeof workspaceRemoveWorktreeResult>
export type WorkspaceCreateFolderParams = z.infer<typeof workspaceCreateFolderParams>
export type WorkspaceCreateFolderResult = z.infer<typeof workspaceCreateFolderResult>
export type WorkspaceDeleteFolderParams = z.infer<typeof workspaceDeleteFolderParams>
export type WorkspaceDeleteFolderResult = z.infer<typeof workspaceDeleteFolderResult>
export type WorkspaceInspectParams = z.infer<typeof workspaceInspectParams>
export type WorkspaceInspectResult = z.infer<typeof workspaceInspectResult>
export type WorkspaceReadFileParams = z.infer<typeof workspaceReadFileParams>
export type WorkspaceReadFileResult = z.infer<typeof workspaceReadFileResult>
export type WorkspaceWriteFileParams = z.infer<typeof workspaceWriteFileParams>
export type WorkspaceWriteFileResult = z.infer<typeof workspaceWriteFileResult>
export type WorkspaceCopyFileParams = z.infer<typeof workspaceCopyFileParams>
export type WorkspaceCopyFileResult = z.infer<typeof workspaceCopyFileResult>
