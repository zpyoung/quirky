/**
 * Large editor saves stage bytes privately on the owning host. The guarded commit is the
 * only mutation of the destination, and every chunk uses the socket that began the save.
 */
import {
  parseFileWriteResult,
  type FileWriteDiskPrecondition,
  type FileWriteResult
} from '../../../shared/file-write-disk-precondition'
import {
  STAGED_BINARY_FILE_SAVE_METHODS,
  STAGED_BINARY_FILE_SAVE_RUNTIME_CAPABILITY,
  STAGED_FILE_SAVE_CHUNK_BYTES,
  STAGED_FILE_SAVE_METHODS,
  STAGED_FILE_SAVE_RUNTIME_CAPABILITY
} from '../../../shared/staged-file-save'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status'
import { callRuntimeRpc } from './runtime-rpc-client'
import { captureRuntimeEnvironmentRequestRevision } from './runtime-environment-revision'
import {
  callRuntimeFileMutationWithCapabilities,
  RuntimeConnectionChangedError
} from './runtime-file-mutation-rpc'
import { bytesToBase64 } from './runtime-paged-file-read'
import type { RuntimeFileOperationArgs } from './runtime-file-client-types'
import { getRelativePathInsideWorktree, withSshMutationExpectation } from './runtime-file-routing'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { toRuntimeWorktreeSelector } from './runtime-worktree-selector'

const CHUNK_TIMEOUT_MS = 30_000
const COMMIT_TIMEOUT_MS = 60_000

type StagedSaveTarget = { kind: 'environment'; environmentId: string }

/** `params` is the one-request write's params: worktree, relative path and ownership fields. */
export async function writeRemoteFileStaged(
  target: StagedSaveTarget,
  params: Record<string, unknown>,
  content: string,
  precondition: FileWriteDiskPrecondition | undefined,
  tooLargeForHost: () => Error,
  beforeSend?: () => void
): Promise<FileWriteResult> {
  return writeFileStaged(
    target,
    params,
    new TextEncoder().encode(content),
    {
      methods: STAGED_FILE_SAVE_METHODS,
      capability: STAGED_FILE_SAVE_RUNTIME_CAPABILITY,
      incompatible: tooLargeForHost,
      guard: precondition ? { diskPrecondition: precondition } : {}
    },
    beforeSend
  )
}

export async function writeRuntimeBinaryFileStaged(
  context: RuntimeFileOperationArgs,
  filePath: string,
  bytes: Uint8Array,
  expectedSha256: string,
  beforeSend: () => void
): Promise<FileWriteResult> {
  const relativePath = getRelativePathInsideWorktree(context.worktreePath, filePath)
  if (!relativePath || !context.worktreeId) {
    throw new Error('This file has no writable workspace path.')
  }
  return writeFileStaged(
    context.target,
    withSshMutationExpectation(context, {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      relativePath
    }),
    bytes,
    {
      methods: STAGED_BINARY_FILE_SAVE_METHODS,
      capability: STAGED_BINARY_FILE_SAVE_RUNTIME_CAPABILITY,
      incompatible: () => new Error('This file needs a newer Quirky host to save binary edits.'),
      guard: { expectedSha256 }
    },
    beforeSend
  )
}

async function writeFileStaged(
  target: RuntimeClientTarget,
  params: Record<string, unknown>,
  bytes: Uint8Array,
  plan: {
    methods: { begin: string; commit: string }
    capability: string
    incompatible: () => Error
    guard: Record<string, unknown>
  },
  beforeSend?: () => void
): Promise<FileWriteResult> {
  const environmentId = target.kind === 'environment' ? target.environmentId : undefined
  const pairingRevision = environmentId
    ? captureRuntimeEnvironmentRequestRevision(environmentId)
    : undefined
  const connectionGeneration = environmentId
    ? getRuntimeEnvironmentConnectionGeneration(environmentId)
    : undefined
  const beginParams = { ...params, totalBytes: bytes.byteLength }
  const { saveId } =
    target.kind === 'local'
      ? await callRuntimeRpc<{ saveId: string }>(target, plan.methods.begin, beginParams)
      : await callRuntimeFileMutationWithCapabilities<{ saveId: string }>(
          target,
          plan.methods.begin,
          async (capabilities) => {
            if (!capabilities.includes(plan.capability)) {
              throw plan.incompatible()
            }
            return { params: beginParams }
          },
          15_000,
          pairingRevision
        )
  const send = <TResult>(method: string, sendParams: unknown, timeoutMs = CHUNK_TIMEOUT_MS) =>
    callRuntimeRpc<TResult>(target, method, sendParams, {
      timeoutMs,
      expectedEnvironmentPairingRevision: pairingRevision,
      beforeSend: () => {
        // Another socket can't continue this save: the host ties it to the one that began it.
        if (
          environmentId &&
          getRuntimeEnvironmentConnectionGeneration(environmentId) !== connectionGeneration
        ) {
          throw new RuntimeConnectionChangedError()
        }
        if (method === plan.methods.commit) {
          beforeSend?.()
        }
      }
    })
  try {
    for (let offset = 0; offset < bytes.length; offset += STAGED_FILE_SAVE_CHUNK_BYTES) {
      const chunk = bytes.subarray(offset, offset + STAGED_FILE_SAVE_CHUNK_BYTES)
      await send(STAGED_FILE_SAVE_METHODS.chunk, {
        saveId,
        offset,
        contentBase64: bytesToBase64(chunk)
      })
    }
    return parseFileWriteResult(
      await send(plan.methods.commit, { saveId, ...plan.guard }, COMMIT_TIMEOUT_MS)
    )
  } catch (error) {
    // Best effort: an idle save is dropped by the host anyway.
    void send(STAGED_FILE_SAVE_METHODS.abort, { saveId }).catch(() => {})
    throw error
  }
}
