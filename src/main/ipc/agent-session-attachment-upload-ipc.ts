import { app } from 'electron'
import type {
  AgentSessionAttachmentPathUploadResult,
  AgentSessionAttachmentUploadTarget
} from '../../shared/agent-session-attachments'
import { resolveEnvironment } from '../../shared/runtime-environment-store'
import { uploadExternalPathsToAgentSessionAttachments } from './agent-session-attachment-upload'
import { assertTrustedExternalFileTransfer } from './external-file-transfer-authority'
import { abortWhenRendererGone } from './renderer-lifetime-abort'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

export function registerAgentSessionAttachmentUploadHandlers(ipcMain: IpcHandleRegistrar): void {
  ipcMain.handle(
    'fs:uploadPathsToAgentSessionAttachments',
    async (
      event,
      args: AgentSessionAttachmentUploadTarget & { paths: string[]; transferId?: string }
    ): Promise<AgentSessionAttachmentPathUploadResult> => {
      assertTrustedExternalFileTransfer(event)
      const userDataPath = app.getPath('userData')
      // Why: a reload or close must stop the transfer; the server sweeps the part file it leaves.
      const lifetime = abortWhenRendererGone(event.sender)
      const transferId = args.transferId
      try {
        return await uploadExternalPathsToAgentSessionAttachments(
          {
            ...args,
            // The manual-disconnect check keys on the resolved id, not whatever selector came in.
            environmentId: resolveEnvironment(userDataPath, args.environmentId).id,
            userDataPath,
            signal: lifetime.signal
          },
          args.paths,
          transferId
            ? (sourcePath, sent, total) => {
                if (!lifetime.signal.aborted && !event.sender.isDestroyed()) {
                  event.sender.send('fs:agentSessionAttachmentProgress', {
                    transferId,
                    sourcePath,
                    sent,
                    total
                  })
                }
              }
            : undefined
        )
      } finally {
        lifetime.dispose()
      }
    }
  )
}
