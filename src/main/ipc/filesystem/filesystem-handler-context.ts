import type { ChildProcess } from 'node:child_process'
import type { FileHandle } from 'node:fs/promises'
import type { Store } from '../../persistence'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/commit-message-agent-environment'
import type { SenderScopedRequestCancellations } from '../sender-scoped-request-cancellation'
import { cleanupLocalTransferPath, syncAndCloseDownloadFile } from './filesystem-download-promotion'

export type DownloadSession = {
  destinationPath: string
  tempPath: string
  destinationExisted: boolean
  handle: FileHandle
  cleanupTimer: ReturnType<typeof setTimeout>
  disposeRendererLifetime: () => void
}

export type FilesystemHandlerContext = {
  store: Store
  commitMessageAgentEnv?: CommitMessageAgentEnvironmentResolvers
  activeTextSearches: Map<string, ChildProcess>
  downloadSessions: Map<string, DownloadSession>
  listFilesCancellations: SenderScopedRequestCancellations
  gitStatusCancellations: SenderScopedRequestCancellations
  gitDiffCancellations: SenderScopedRequestCancellations
  closeDownloadSession: (
    transferId: string,
    cleanupTemp: boolean
  ) => Promise<DownloadSession | null>
}

export function createFilesystemHandlerContext(
  store: Store,
  commitMessageAgentEnv: CommitMessageAgentEnvironmentResolvers | undefined,
  listFilesCancellations: SenderScopedRequestCancellations,
  gitStatusCancellations: SenderScopedRequestCancellations,
  gitDiffCancellations: SenderScopedRequestCancellations
): FilesystemHandlerContext {
  const activeTextSearches = new Map<string, ChildProcess>()
  const downloadSessions = new Map<string, DownloadSession>()

  const closeDownloadSession = async (
    transferId: string,
    cleanupTemp: boolean
  ): Promise<DownloadSession | null> => {
    const session = downloadSessions.get(transferId)
    if (!session) {
      return null
    }
    downloadSessions.delete(transferId)
    session.disposeRendererLifetime()
    clearTimeout(session.cleanupTimer)
    if (!cleanupTemp) {
      try {
        await syncAndCloseDownloadFile(session.handle)
      } catch (error) {
        await cleanupLocalTransferPath(session.tempPath)
        throw error
      }
      return session
    }
    await session.handle.close().catch(() => {})
    await cleanupLocalTransferPath(session.tempPath)
    return session
  }

  return {
    store,
    commitMessageAgentEnv,
    activeTextSearches,
    downloadSessions,
    listFilesCancellations,
    gitStatusCancellations,
    gitDiffCancellations,
    closeDownloadSession
  }
}
