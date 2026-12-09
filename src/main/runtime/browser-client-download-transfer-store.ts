import type { ExecutionHostId } from '../../shared/execution-host'
import { BrowserClientDownloadTransferStore } from './browser-client-download-transfers'
import {
  captureRuntimeFileMutationExpectation,
  type RuntimeFileMutationExpectation
} from './files/file-mutation-expectation'

type ExpectationArgs = [
  expectedSshConnectionGeneration: number | undefined,
  expectedSshTargetId: string | undefined,
  expectedExecutionHostId: string
]

type RuntimeFileChannelHost = {
  resolveRuntimeFileTarget(selector: string): Promise<{ executionHostId: ExecutionHostId }>
  writeFileExplorerFileBase64Chunk(
    worktree: string,
    relativePath: string,
    contentBase64: string,
    append: boolean,
    ...expectation: ExpectationArgs
  ): Promise<unknown>
  commitFileExplorerUpload(
    worktree: string,
    tempRelativePath: string,
    finalRelativePath: string,
    ...expectation: ExpectationArgs
  ): Promise<unknown>
  deleteFileExplorerPath(
    worktree: string,
    relativePath: string,
    recursive: boolean,
    ...expectation: ExpectationArgs
  ): Promise<unknown>
  statRuntimeFile(worktree: string, relativePath: string): Promise<unknown>
}

function expectationArgs(expectation: RuntimeFileMutationExpectation): ExpectationArgs {
  return [
    expectation.expectedSshConnectionGeneration,
    expectation.expectedSshTargetId,
    expectation.expectedExecutionHostId
  ]
}

// Release runs from the lease registry, which only knows the runtime by id; the store itself is
// only ever created for a file-channel host.
type DownloadTransferRuntime = RuntimeFileChannelHost | { getRuntimeId(): string }

const stores = new WeakMap<DownloadTransferRuntime, BrowserClientDownloadTransferStore>()

/**
 * Drops every staged download a page still owns.
 *
 * Runs on the runtime side of page retirement and lease fencing, so cleanup happens even when the
 * client transport that would have sent the abort is already gone. No-op for a runtime that never
 * opened a file channel.
 */
export function releaseBrowserClientDownloadTransfersForPage(
  runtime: DownloadTransferRuntime,
  browserPageId: string,
  pageHostGeneration?: number
): Promise<void> {
  return stores.get(runtime)?.releasePage(browserPageId, pageHostGeneration) ?? Promise.resolve()
}

export function getBrowserClientDownloadTransferStore(
  runtime: RuntimeFileChannelHost
): BrowserClientDownloadTransferStore {
  let store = stores.get(runtime)
  if (!store) {
    store = new BrowserClientDownloadTransferStore({
      // The server is the writer: pin the workspace's current host for the whole transfer.
      pinWorkspaceHost: async (workspaceId) =>
        captureRuntimeFileMutationExpectation(
          (await runtime.resolveRuntimeFileTarget(workspaceId)).executionHostId
        ),
      writeChunk: async ({ workspaceId, expectation, relativePath, contentBase64, append }) => {
        await runtime.writeFileExplorerFileBase64Chunk(
          workspaceId,
          relativePath,
          contentBase64,
          append,
          ...expectationArgs(expectation)
        )
      },
      commit: async ({ workspaceId, expectation, tempRelativePath, finalRelativePath }) => {
        await runtime.commitFileExplorerUpload(
          workspaceId,
          tempRelativePath,
          finalRelativePath,
          ...expectationArgs(expectation)
        )
      },
      remove: async ({ workspaceId, expectation, relativePath }) => {
        await runtime.deleteFileExplorerPath(
          workspaceId,
          relativePath,
          false,
          ...expectationArgs(expectation)
        )
      },
      exists: async ({ workspaceId, relativePath }) => {
        try {
          await runtime.statRuntimeFile(workspaceId, relativePath)
          return true
        } catch {
          return false
        }
      }
    })
    stores.set(runtime, store)
  }
  return store
}
