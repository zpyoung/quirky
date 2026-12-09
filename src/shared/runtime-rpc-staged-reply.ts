import { z } from 'zod'

export const RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY = 'rpc.staged-reply.v1'
export const RUNTIME_RPC_REPLY_STAGED_CODE = 'reply_staged'
export const RUNTIME_RPC_READ_STAGED_REPLY_METHOD = 'rpc.readStagedReply'
export const RUNTIME_RPC_MAX_STAGED_REPLY_BYTES = 64 * 1024 * 1024
// Why: even after JSON escaping a part fits in the encrypted reply's 4 MiB plain-text budget.
export const RUNTIME_RPC_STAGED_REPLY_PART_CHARS = 1024 * 1024

export const RuntimeRpcStagedReplyHandleSchema = z.object({
  replyId: z.uuid(),
  length: z.number().int().positive().max(RUNTIME_RPC_MAX_STAGED_REPLY_BYTES)
})
export type RuntimeRpcStagedReplyHandle = z.infer<typeof RuntimeRpcStagedReplyHandleSchema>

export const RuntimeRpcReadStagedReplyParamsSchema = z.object({
  replyId: z.uuid(),
  offset: z.number().int().nonnegative()
})
export type RuntimeRpcReadStagedReplyParams = z.infer<typeof RuntimeRpcReadStagedReplyParamsSchema>

export const RuntimeRpcStagedReplyPartSchema = z.object({
  text: z.string().min(1).max(RUNTIME_RPC_STAGED_REPLY_PART_CHARS)
})
