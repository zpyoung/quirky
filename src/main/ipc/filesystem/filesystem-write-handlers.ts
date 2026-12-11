import { ipcMain as defaultIpcMain, shell } from 'electron'
import { lstat } from 'node:fs/promises'
import { rm } from '../../asar-transparent-fs'
import type { SshMutationExpectation } from '../../../shared/ssh-types'
import { assertSshMutationExpectation } from '../../ssh/connection/ssh-connection-generation'
import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'
import type { LocalFileAccess } from '../../../shared/local-file-access'
import {
  resolveDesktopAuthorizedPath,
  resolveLocalWriteRequestPath
} from '../local-file-access-resolution'
import { isENOENT } from '../filesystem-path-containment'
import { registerFilesystemMutationHandlers } from '../filesystem-mutations'
import { registerAgentSessionAttachmentUploadHandlers } from '../agent-session-attachment-upload-ipc'
import type { FilesystemHandlerContext } from './filesystem-handler-context'
import type {
  FileWriteDiskPrecondition,
  FileWriteResult
} from '../../../shared/file-write-disk-precondition'
import { writeLocalTextFileWithDiskPrecondition } from './local-disk-write-precondition'
import { TRASH_DELETE_FAILED_MESSAGE } from '../../../shared/trash-delete-failure'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export function registerFilesystemWriteHandlers(
  context: FilesystemHandlerContext,
  ipcMain: IpcHandleRegistrar = defaultIpcMain
): void {
  const { store } = context

  ipcMain.handle(
    'fs:writeFile',
    async (
      _event,
      args: {
        filePath: string
        content: string
        connectionId?: string
        access?: LocalFileAccess
        diskPrecondition?: FileWriteDiskPrecondition
      } & SshMutationExpectation
    ): Promise<FileWriteResult> => {
      assertSshMutationExpectation(
        args.connectionId,
        args.expectedSshTargetId,
        args.expectedSshConnectionGeneration,
        args.expectedExecutionHostId
      )
      if (args.connectionId) {
        throw new SshHostNotServedError(args.connectionId)
      }
      const filePath = await resolveLocalWriteRequestPath(args.filePath, args.access, store)
      try {
        const fileStats = await lstat(filePath)
        if (fileStats.isDirectory()) {
          throw new Error('Cannot write to a directory')
        }
      } catch (error) {
        if (!isENOENT(error)) {
          throw error
        }
      }
      return writeLocalTextFileWithDiskPrecondition(filePath, args.content, args.diskPrecondition)
    }
  )

  ipcMain.handle(
    'fs:deletePath',
    async (
      _event,
      args: {
        targetPath: string
        connectionId?: string
        recursive?: boolean
        permanent?: boolean
      } & SshMutationExpectation
    ): Promise<void> => {
      assertSshMutationExpectation(
        args.connectionId,
        args.expectedSshTargetId,
        args.expectedSshConnectionGeneration,
        args.expectedExecutionHostId
      )
      if (args.connectionId) {
        throw new SshHostNotServedError(args.connectionId)
      }
      // Why: preserve the symlink so we delete the link, not its target (realpath would trash the real file, possibly outside all roots).
      const targetPath = await resolveDesktopAuthorizedPath(args.targetPath, store, {
        preserveSymlink: true
      })
      if (args.permanent === true) {
        await rm(targetPath, { recursive: args.recursive === true, force: true })
        return
      }
      // Why: swallow ENOENT so an external delete racing this UI delete stays idempotent (design §7.1).
      try {
        await shell.trashItem(targetPath)
      } catch (error) {
        if (isENOENT(error)) {
          return
        }
        // Tagged so the renderer can offer permanent deletion (e.g. drive with Recycle Bin disabled).
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(`${TRASH_DELETE_FAILED_MESSAGE}: ${reason}`)
      }
    }
  )

  registerFilesystemMutationHandlers(store, ipcMain)
  registerAgentSessionAttachmentUploadHandlers(ipcMain)
}
