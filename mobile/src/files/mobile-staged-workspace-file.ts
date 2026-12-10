import { z } from 'zod'
import type { FileWriteDiskPrecondition } from '../../../src/shared/file-write-disk-precondition'
import {
  STAGED_FILE_SAVE_CHUNK_BYTES,
  STAGED_FILE_SAVE_LIMITS,
  STAGED_FILE_SAVE_METHODS,
  STAGED_FILE_UPLOAD_METHODS
} from '../../../src/shared/staged-file-save'
import type { RpcClient } from '../transport/rpc-client'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { WorkspaceFileMutationPin } from './mobile-workspace-file-mutations'

const beginResult = rpcResultVariant(
  'workspace-file-stage',
  z.looseObject({ saveId: z.string().uuid() })
)
const written = rpcResultVariant('file-mutated', z.looseObject({ ok: z.literal(true) }))
export const guardedFileWriteResult = rpcResultVariant(
  'guarded-file-write',
  z.union([
    z.looseObject({ ok: z.literal(true) }),
    z.looseObject({
      ok: z.literal(false),
      diskConflict: z.enum(['changed', 'missing', 'not-utf8'])
    })
  ])
)
const saveBegin = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-stage-save',
    method: STAGED_FILE_SAVE_METHODS.begin,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: beginResult
  })
)
const uploadBegin = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-stage-upload',
    method: STAGED_FILE_UPLOAD_METHODS.begin,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: beginResult
  })
)
const chunk = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-stage-chunk',
    method: STAGED_FILE_SAVE_METHODS.chunk,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: written
  })
)
const commitSave = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-commit-save',
    method: STAGED_FILE_SAVE_METHODS.commit,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: guardedFileWriteResult
  })
)
const commitUpload = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-commit-upload',
    method: STAGED_FILE_UPLOAD_METHODS.commit,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: written
  })
)
const abort = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-abort-stage',
    method: STAGED_FILE_SAVE_METHODS.abort,
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: written
  })
)
const options = { failWhenDisconnected: true, timeoutMs: 30_000 }

export async function stageWorkspaceFile({
  client,
  pin,
  relativePath,
  base64,
  bytes,
  diskPrecondition,
  onProgress
}: {
  client: RpcClient
  pin: WorkspaceFileMutationPin
  relativePath: string
  base64: string
  bytes: number
  diskPrecondition?: FileWriteDiskPrecondition
  onProgress?: (sent: number, bytes: number) => void
}) {
  if (bytes > STAGED_FILE_SAVE_LIMITS.maxBytesPerSave) {
    throw new Error('This file is too large to send.')
  }
  pin.ensureCurrent()
  const begin = diskPrecondition ? saveBegin : uploadBegin
  const { saveId } = begin.interpret(
    await begin.request(client, { ...pin.params, relativePath, totalBytes: bytes }, options)
  )
  const window = (STAGED_FILE_SAVE_CHUNK_BYTES / 3) * 4
  let committed = false
  try {
    for (
      let index = 0, offset = 0;
      index < base64.length;
      index += window, offset += STAGED_FILE_SAVE_CHUNK_BYTES
    ) {
      pin.ensureCurrent()
      chunk.interpret(
        await chunk.request(
          client,
          { saveId, offset, contentBase64: base64.slice(index, index + window) },
          options
        )
      )
      onProgress?.(Math.min(offset + STAGED_FILE_SAVE_CHUNK_BYTES, bytes), bytes)
    }
    pin.ensureCurrent()
    const result = diskPrecondition
      ? commitSave.interpret(
          await commitSave.request(client, { saveId, diskPrecondition }, options)
        )
      : commitUpload.interpret(await commitUpload.request(client, { saveId }, options))
    committed = true
    return result
  } finally {
    if (!committed) {
      // An abort on a replaced connection cannot address the prior socket's staging slot.
      void abort.request(client, { saveId }, options).catch(() => {})
    }
  }
}
