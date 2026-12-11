import { z } from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { reviewGitDiffSchema } from '../session/diff-review-reply-schema'
import { gitStatusHostPayloadSchema } from './git-status-reply-schema'
import { gitCommitCompareResultSchema } from './git-compare-reply-schema'
import { gitHistoryResultSchema } from './git-history-reply-schema'
import { mobileBlameSchema } from './mobile-blame-operation'

const refSchema = z.object({ id: z.string(), name: z.string(), category: z.string().optional() })
const graphPage = gitHistoryResultSchema.extend({
  refs: z.array(refSchema).optional(),
  currentRef: refSchema.optional(),
  nextCursor: z.string().nullable(),
  truncated: z.boolean().optional()
})
const head = z.object({ ref: z.string().nullable(), oid: z.string().nullable() })
const operation = z.object({
  kind: z.enum(['merge', 'rebase', 'cherry-pick', 'revert']),
  runId: z.string().regex(/^[a-f0-9]{64}$/)
})
const scmResult = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('repositories'), paths: z.array(z.string()) }),
  z.object({ kind: z.literal('status'), status: gitStatusHostPayloadSchema }),
  z.object({ kind: z.literal('file-diff'), diff: reviewGitDiffSchema }),
  z.object({ kind: z.literal('paused-operation'), operation: operation.nullable() }),
  z.object({
    kind: z.literal('blame-file'),
    blame: mobileBlameSchema,
    repositoryPath: z.string().optional()
  }),
  z.object({
    kind: z.literal('branches'),
    current: z.string().nullable(),
    head: head.optional(),
    local: z.array(z.string()),
    remote: z.array(z.string())
  }),
  z.object({ kind: z.literal('graph'), page: graphPage }),
  z.object({
    kind: z.literal('details'),
    compare: gitCommitCompareResultSchema,
    message: z.string()
  })
])
const done = z.object({ kind: z.literal('done') })

export type MobileScmResult = z.output<typeof scmResult>
export const mobileScmRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.scm-read',
    method: 'git.scm',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('scm-result', scmResult)
  })
)
export const mobileFolderScmWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.folder-scm-write',
    method: 'git.folderScmMutate',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('scm-done', done)
  })
)
export const mobileGraphCommitWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.graph-commit-write',
    method: 'git.graphCommitAction',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('scm-done', done)
  })
)
