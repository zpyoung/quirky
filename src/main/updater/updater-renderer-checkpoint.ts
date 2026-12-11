import { randomUUID } from 'node:crypto'
import { ipcMain, type IpcMainEvent, type WebContents } from 'electron'
import {
  REMOTE_UPDATE_CHECKPOINT_REQUEST,
  REMOTE_UPDATE_CHECKPOINT_REPLY
} from '../../shared/updater-renderer-events'

const CHECKPOINT_TIMEOUT_MS = 15_000
const CHECKPOINT_FAILED =
  'The desktop could not back up unsaved changes. Review them in Quirky before retrying the update.'

export async function prepareDesktopForRemoteUpdate(contents: WebContents): Promise<() => void> {
  if (contents.isDestroyed() || contents.isCrashed() || contents.isLoadingMainFrame()) {
    throw new Error(CHECKPOINT_FAILED)
  }
  const frame = contents.mainFrame
  const requestId = randomUUID()
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const fail = (): void => reject(new Error(CHECKPOINT_FAILED))
  const timeout = setTimeout(fail, CHECKPOINT_TIMEOUT_MS)
  const onReply = (event: IpcMainEvent, id: unknown, ok: unknown): void => {
    if (event.sender === contents && event.senderFrame === frame && id === requestId) {
      if (ok === true) {
        resolve()
      } else {
        fail()
      }
    }
  }
  const abort = (): void => {
    if (!contents.isDestroyed() && !contents.isCrashed()) {
      contents.send('updater:quitAndInstallAborted', requestId)
    }
  }
  ipcMain.on(REMOTE_UPDATE_CHECKPOINT_REPLY, onReply)
  contents.once('destroyed', fail)
  contents.once('render-process-gone', fail)
  contents.once('did-start-loading', fail)
  try {
    contents.send(REMOTE_UPDATE_CHECKPOINT_REQUEST, requestId)
    await promise
    return abort
  } catch (error) {
    abort()
    throw error
  } finally {
    clearTimeout(timeout)
    ipcMain.removeListener(REMOTE_UPDATE_CHECKPOINT_REPLY, onReply)
    contents.removeListener('destroyed', fail)
    contents.removeListener('render-process-gone', fail)
    contents.removeListener('did-start-loading', fail)
  }
}
