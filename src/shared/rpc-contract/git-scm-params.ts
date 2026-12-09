import { z } from 'zod'

const text = z.string().min(1)
const path = text.max(8192).refine((value) => !value.includes('\0'))
const oid = text.regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i)
const file = { filePath: path, oldPath: path.optional() }

export const GitScmParams = z.object({
  target: z.union([
    z.object({ worktree: text.max(8192) }),
    z.object({ folderWorkspaceId: text.max(256), repositoryPath: path.optional() })
  ]),
  command: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('graph'),
      ref: text.max(1024).optional(),
      cursor: text.max(80).optional()
    }),
    z.object({ kind: z.literal('details'), commit: oid }),
    z.object({
      kind: z.literal('commit-action'),
      commit: oid,
      action: z.enum(['detach', 'cherry-pick', 'revert'])
    }),
    z.object({ kind: z.literal('branches') }),
    z.object({
      kind: z.literal('switch'),
      branch: text.max(1024),
      mode: z.enum(['local', 'remote', 'create'])
    }),
    z.object({ kind: z.literal('repositories') }),
    z.object({
      kind: z.literal('blame-file'),
      filePath: path,
      knownHeadOid: text.max(72).optional()
    }),
    z.object({ kind: z.literal('status') }),
    z.object({ kind: z.literal('file-diff'), ...file, staged: z.boolean() }),
    z.object({ kind: z.literal('commit-diff'), ...file, commit: oid, parent: oid.nullish() }),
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
  ])
})
