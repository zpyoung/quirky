import { z } from 'zod'
import { projectScope } from './project-catalog'
import { workspaceHandle, workspaceOperationId } from './workspace-operations'

const commitOid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const sha256 = z.string().regex(/^[a-f0-9]{64}$/)

const refusal = z.strictObject({
  status: z.literal('refused'),
  code: z.enum([
    'not_found',
    'not_owned',
    'changed',
    'active_sessions',
    'shared',
    'too_large',
    'unreadable',
    'removal_failed'
  ]),
  reason: z.string().min(1).max(1000)
})

export const workspaceDiscardPreviewParams = z.strictObject({
  projectKey: projectScope,
  workspaceId: workspaceHandle
})

export const workspaceDiscardPreviewResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ready'),
    headOid: commitOid,
    /** Covers the commit, the index, and the contents of changed and untracked files. */
    changeDigest: sha256,
    changedFiles: z.number().int().nonnegative(),
    /** Not in the digest. An ignored folder counts once. */
    ignoredFiles: z.number().int().nonnegative()
  }),
  refusal
])

export const workspaceDiscardParams = z.strictObject({
  operationId: workspaceOperationId,
  projectKey: projectScope,
  workspaceId: workspaceHandle,
  expectedHeadOid: commitOid,
  expectedChangeDigest: sha256,
  /** Also delete the branch this worktree was made with, though it isn't merged. */
  deleteBranch: z.boolean()
})

export const workspaceDiscardResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('discarded'), branchKept: z.string().nullable() }),
  refusal
])

export type WorkspaceDiscardRefusal = z.infer<typeof refusal>
export type WorkspaceDiscardPreviewParams = z.infer<typeof workspaceDiscardPreviewParams>
export type WorkspaceDiscardPreviewResult = z.infer<typeof workspaceDiscardPreviewResult>
export type WorkspaceDiscardParams = z.infer<typeof workspaceDiscardParams>
export type WorkspaceDiscardResult = z.infer<typeof workspaceDiscardResult>
