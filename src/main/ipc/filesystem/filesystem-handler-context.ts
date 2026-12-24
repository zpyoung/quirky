import type { FileHandle } from 'node:fs/promises'
import type { Store } from '../../persistence'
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
  downloadSessions: Map<string, DownloadSession>
  closeDownloadSession: (
    transferId: string,
    cleanupTemp: boolean
  ) => Promise<DownloadSession | null>
}

export function createFilesystemHandlerContext(store: Store): FilesystemHandlerContext {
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
    downloadSessions,
    closeDownloadSession
  }
}
