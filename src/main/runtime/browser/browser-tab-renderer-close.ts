import { randomUUID } from 'node:crypto'
import { ipcMain } from 'electron'
import type { BrowserTabCloseRequest } from '../../../shared/browser-page-command-target'
import { BrowserError } from '../../browser/browser-error'

export function closeBrowserTabInRenderer(
  renderer: Electron.WebContents,
  target: Omit<BrowserTabCloseRequest, 'requestId'>
): Promise<void> {
  const requestId = randomUUID()
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const finish = () => {
    clearTimeout(timer)
    ipcMain.removeListener('browser:tabCloseReply', handler)
  }
  const timer = setTimeout(() => {
    finish()
    reject(new Error('Tab close timed out'))
  }, 10_000)
  const handler = (
    event: Electron.IpcMainEvent,
    reply: { requestId: string; error?: string; code?: 'browser_tab_not_found' }
  ): void => {
    if (event.sender !== renderer || reply?.requestId !== requestId) {
      return
    }
    finish()
    if (reply.error) {
      reject(
        reply.code === 'browser_tab_not_found'
          ? new BrowserError('browser_tab_not_found', reply.error)
          : new Error(reply.error)
      )
    } else {
      resolve()
    }
  }
  ipcMain.on('browser:tabCloseReply', handler)
  try {
    renderer.send('browser:requestTabClose', { requestId, ...target })
  } catch (error) {
    finish()
    reject(error)
  }
  return promise
}
