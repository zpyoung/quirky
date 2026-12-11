import { z } from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

export const mobileBlameSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ready'),
    headText: z.string(),
    ranges: z.array(z.number().int().min(0)).refine((ranges) => ranges.length % 3 === 0),
    commits: z.array(
      z.object({
        oid: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i),
        author: z.string(),
        authorTime: z.number().finite(),
        summary: z.string()
      })
    )
  }),
  z.object({ kind: z.enum(['untracked', 'too-large', 'unavailable', 'unchanged']) })
])

export const mobileBlameRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.blame-file',
    method: 'git.blame',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('blame-result', mobileBlameSchema)
  })
)
