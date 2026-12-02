import { posix } from 'node:path'
import { z } from 'zod'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import type { AttachFileDestination } from './workstream-attach-file'
import { callPeer, type HostReadRuntime } from './workstream-host-reads'

const PEER_WRITE_TIMEOUT_MS = 60_000
// a multiple of 4 so every chunk is valid base64 on its own
const BASE64_CHUNK_CHARS = 1024 * 1024

export type HostWriteRuntime = Pick<
  HostReadRuntime,
  'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
>

const peerWorktreeShow = z.object({ worktree: z.object({ path: z.string() }) })
const peerFolderListing = z.object({
  folderWorkspaces: z.array(z.object({ id: z.string(), folderPath: z.string() }))
})

function peerUnavailable(error: unknown): PublicRpcError {
  return new PublicRpcError(
    'unavailable',
    'host_unreachable',
    [],
    undefined,
    `The workspace's host could not be reached${error instanceof Error ? `: ${error.message}` : '.'}`
  )
}

async function readWorkspaceRoot(
  runtime: HostWriteRuntime,
  environmentId: string,
  target: { selector: string; folderWorkspaceId: string | null }
): Promise<string> {
  if (target.folderWorkspaceId === null) {
    const { worktree } = peerWorktreeShow.parse(
      await callPeer(runtime, environmentId, 'worktree.show', { worktree: target.selector })
    )
    return worktree.path
  }
  const { folderWorkspaces } = peerFolderListing.parse(
    await callPeer(runtime, environmentId, 'folderWorkspace.list', {})
  )
  const folder = folderWorkspaces.find((entry) => entry.id === target.folderWorkspaceId)
  if (!folder) {
    throw new Error('workspace_not_found')
  }
  return folder.folderPath
}

/**
 * A workspace on a paired runtime, written through that runtime's file methods. `selector` is the
 * workspace as the peer addresses it; any peer failure surfaces as `unavailable`.
 */
export async function createPeerAttachDestination(
  runtime: HostWriteRuntime,
  environmentId: string,
  target: { selector: string; folderWorkspaceId: string | null }
): Promise<AttachFileDestination> {
  let workspaceRoot: string
  try {
    workspaceRoot = await readWorkspaceRoot(runtime, environmentId, target)
  } catch (error) {
    throw peerUnavailable(error)
  }
  const call = (method: string, params: Record<string, unknown>) =>
    callPeer(
      runtime,
      environmentId,
      method,
      { worktree: target.selector, ...params },
      PEER_WRITE_TIMEOUT_MS
    )
  return {
    workspaceRoot,
    async writeFileBase64(filePath, contentBase64) {
      const relativePath = posix.relative(workspaceRoot, filePath)
      try {
        // the peer creates a file exclusively, so a copy from an earlier attach goes first
        await call('files.delete', { relativePath }).catch(() => undefined)
        for (
          let offset = 0;
          offset === 0 || offset < contentBase64.length;
          offset += BASE64_CHUNK_CHARS
        ) {
          await call('files.writeBase64Chunk', {
            relativePath,
            contentBase64: contentBase64.slice(offset, offset + BASE64_CHUNK_CHARS),
            append: offset > 0
          })
        }
      } catch (error) {
        throw peerUnavailable(error)
      }
    },
    // the peer exposes no git-exclude method, so the copy may show in that checkout's status
    excludeFromGit: () => Promise.resolve()
  }
}
