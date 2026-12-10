import { z } from 'zod'
import { Buffer } from 'buffer'
import { getDiskBaselineSignature } from '../../../src/shared/disk-baseline-signature'
import { REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES } from '../../../src/shared/remote-runtime-memory-limits'
import type { RpcClient } from '../transport/rpc-client'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import {
  captureMobileFileMutationOwnership,
  type MobileFileMutationOwnership
} from './mobile-file-mutation-ownership'
import { guardedFileWriteResult, stageWorkspaceFile } from './mobile-staged-workspace-file'

const written = rpcResultVariant('file-mutated', z.looseObject({ ok: z.literal(true) }))
const mutationOptions = { failWhenDisconnected: true, timeoutMs: 30_000 }
const createFile = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-create-file',
    method: 'files.createFile',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: written
  })
)
const createFolder = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-create-folder',
    method: 'files.createDirNoClobber',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: written
  })
)
const rename = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-rename',
    method: 'files.rename',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: written
  })
)
const copy = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-copy',
    method: 'files.copy',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: written
  })
)
const remove = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-delete',
    method: 'files.delete',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: written
  })
)
const write = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-save',
    method: 'files.writeIfUnchanged',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: guardedFileWriteResult
  })
)

export function childWorkspacePath(parent: string, name: string): string {
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    name.toLowerCase() === '.git' ||
    /[/\\]/u.test(name) ||
    name.includes('\0')
  ) {
    throw new Error('Enter a single file or folder name.')
  }
  return parent ? `${parent}/${name}` : name
}

export type WorkspaceFileMutationPin = {
  params: MobileFileMutationOwnership & { worktree: string }
  ensureCurrent: () => void
}

export async function pinWorkspaceFileMutation(
  client: RpcClient,
  worktreeId: string,
  active: () => boolean
): Promise<WorkspaceFileMutationPin> {
  const worktree = `id:${worktreeId}`
  const generation = client.getGeneration?.() ?? 0
  const owner = await captureMobileFileMutationOwnership(client, worktree)
  const ensureCurrent = () => {
    if (!active() || (client.getGeneration?.() ?? 0) !== generation) {
      throw new Error('The workspace connection changed. Open the file or folder again.')
    }
  }
  ensureCurrent()
  return { params: { worktree, ...owner }, ensureCurrent }
}

export type WorkspaceFileMutation =
  | { kind: 'file' | 'folder'; path: string }
  | { kind: 'rename' | 'copy'; path: string; destination: string }
  | { kind: 'delete'; path: string; recursive: boolean }

export async function mutateWorkspaceFile(
  client: RpcClient,
  pin: WorkspaceFileMutationPin,
  mutation: WorkspaceFileMutation
): Promise<void> {
  pin.ensureCurrent()
  const params = { ...pin.params, relativePath: mutation.path }
  switch (mutation.kind) {
    case 'file':
      createFile.interpret(await createFile.request(client, params, mutationOptions))
      break
    case 'folder':
      createFolder.interpret(await createFolder.request(client, params, mutationOptions))
      break
    case 'rename':
      rename.interpret(
        await rename.request(
          client,
          { ...pin.params, oldRelativePath: mutation.path, newRelativePath: mutation.destination },
          mutationOptions
        )
      )
      break
    case 'copy':
      copy.interpret(
        await copy.request(
          client,
          {
            ...pin.params,
            sourceRelativePath: mutation.path,
            destinationRelativePath: mutation.destination
          },
          mutationOptions
        )
      )
      break
    case 'delete':
      remove.interpret(
        await remove.request(client, { ...params, recursive: mutation.recursive }, mutationOptions)
      )
      break
  }
}

export async function saveWorkspaceFile(
  client: RpcClient,
  pin: WorkspaceFileMutationPin,
  relativePath: string,
  content: string,
  base: string
) {
  const diskPrecondition = {
    expectedSignature: getDiskBaselineSignature(base),
    requireLosslessUtf8: true
  }
  pin.ensureCurrent()
  const result =
    Buffer.byteLength(JSON.stringify(content)) > REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES
      ? await stageWorkspaceFile({
          client,
          pin,
          relativePath,
          base64: Buffer.from(content).toString('base64'),
          bytes: Buffer.byteLength(content),
          diskPrecondition
        })
      : write.interpret(
          await write.request(
            client,
            { ...pin.params, relativePath, content, diskPrecondition },
            mutationOptions
          )
        )
  if (!result.ok) {
    throw new Error(
      result.diskConflict === 'missing'
        ? 'This file was deleted on the host. Your edits are still here.'
        : result.diskConflict === 'not-utf8'
          ? 'This file is no longer valid UTF-8. Your edits are still here.'
          : 'This file changed on the host. Copy your edits before reloading.'
    )
  }
}
