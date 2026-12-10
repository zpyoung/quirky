import { Buffer } from 'node:buffer'
import {
  invalidRemoteRuntimeResponseError,
  parseRemoteRuntimeRpcFrame
} from './remote-runtime-request-frames'
import type { RuntimeRpcResponse } from './runtime-rpc-envelope'
import {
  RUNTIME_RPC_MAX_STAGED_REPLY_BYTES,
  RUNTIME_RPC_REPLY_STAGED_CODE,
  RuntimeRpcStagedReplyHandleSchema,
  RuntimeRpcStagedReplyPartSchema,
  type RuntimeRpcReadStagedReplyParams
} from './runtime-rpc-staged-reply'

export async function readRuntimeRpcStagedReply<TResult>(
  response: RuntimeRpcResponse<TResult>,
  readPart: (params: RuntimeRpcReadStagedReplyParams) => Promise<RuntimeRpcResponse<unknown>>
): Promise<RuntimeRpcResponse<TResult>> {
  if (response.ok || response.error.code !== RUNTIME_RPC_REPLY_STAGED_CODE) {
    return response
  }
  const handle = RuntimeRpcStagedReplyHandleSchema.safeParse(response.error.data)
  const runtimeId = response._meta?.runtimeId
  if (!handle.success || !runtimeId) {
    throw invalidStagedReply()
  }
  const { replyId, length } = handle.data
  const parts: string[] = []
  let offset = 0
  let bytes = 0
  while (offset < length) {
    const part = await readPart({ replyId, offset })
    if (!part.ok) {
      return part
    }
    const parsed = RuntimeRpcStagedReplyPartSchema.safeParse(part.result)
    if (!parsed.success || part._meta.runtimeId !== runtimeId) {
      throw invalidStagedReply()
    }
    const { text } = parsed.data
    offset += text.length
    bytes += Buffer.byteLength(text, 'utf8')
    if (offset > length || bytes > RUNTIME_RPC_MAX_STAGED_REPLY_BYTES) {
      throw invalidStagedReply()
    }
    parts.push(text)
  }
  const frame = parseRemoteRuntimeRpcFrame(parts.join(''))
  if (
    frame.type !== 'response' ||
    frame.response.id !== response.id ||
    frame.response._meta?.runtimeId !== runtimeId
  ) {
    throw invalidStagedReply()
  }
  // SAFETY: the envelope is checked; as for a single-frame reply the caller supplies the result type.
  return frame.response as RuntimeRpcResponse<TResult>
}

function invalidStagedReply() {
  return invalidRemoteRuntimeResponseError(
    'Remote Quirky runtime returned an invalid staged reply.'
  )
}
