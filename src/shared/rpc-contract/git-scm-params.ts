import { z } from 'zod'
import { GitPausedOperationRequest } from './git-params'

const text = z.string().min(1)
const path = text.max(8192).refine((value) => !value.includes('\0'))
const oid = text.regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i)
const file = { filePath: path, oldPath: path.optional() }
const worktree = text.max(8192)
const branch = text.max(1024)
const expectedHead = z.object({
  ref: z.string().startsWith('refs/heads/').max(2048).nullable(),
  oid: oid.nullable()
})
const target = z.union([
  z.object({ worktree }),
  z.object({ folderWorkspaceId: text.max(256), repositoryPath: path.optional() })
])

export const GitScmParams = z.object({
  target,
  command: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('graph'),
      ref: text.max(1024).optional(),
      cursor: text.max(80).optional()
    }),
    z.object({ kind: z.literal('details'), commit: oid }),
    z.object({ kind: z.literal('branches') }),
    z.object({ kind: z.literal('repositories') }),
    z.object({ kind: z.literal('paused-operation') }),
    z.object({
      kind: z.literal('blame-file'),
      filePath: path,
      knownHeadOid: text.max(72).optional()
    }),
    z.object({ kind: z.literal('status') }),
    z.object({ kind: z.literal('file-diff'), ...file, staged: z.boolean() }),
    z.object({ kind: z.literal('commit-diff'), ...file, commit: oid, parent: oid.nullish() })
  ])
})

const graphCommitAction = z.object({
  kind: z.literal('commit-action'),
  commit: oid,
  action: z.enum(['detach', 'cherry-pick', 'revert']),
  expectedHead
})
const switchBranch = z.object({
  kind: z.literal('switch'),
  branch,
  mode: z.enum(['local', 'remote', 'create']),
  expectedHead
})
const indexMutations = [
  z.object({ kind: z.literal('stage'), filePath: path }),
  z.object({ kind: z.literal('unstage'), filePath: path }),
  z.object({
    kind: z.literal('commit'),
    message: z
      .string()
      .trim()
      .min(1)
      .max(64 * 1024)
  })
] as const

export const GitScmMutateParams = z.object({
  target,
  command: z.discriminatedUnion('kind', [graphCommitAction, switchBranch, ...indexMutations])
})

export const GitFolderScmMutateParams = z.strictObject({
  target: z.strictObject({ folderWorkspaceId: text.max(256), repositoryPath: path }),
  command: z.discriminatedUnion('kind', [
    ...indexMutations,
    switchBranch,
    z.object({ kind: z.literal('paused-operation'), request: GitPausedOperationRequest })
  ])
})

export const GitGraphCommitActionParams = z.object({ target, command: graphCommitAction })

export const GitSwitchLocalBranchParams = z.strictObject({ worktree, branch, expectedHead })
